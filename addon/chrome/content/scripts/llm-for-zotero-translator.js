// LLM for Zotero Translator（llm-for-zotero 伴生插件：把 MinerU 解析出的 Markdown 译成简体中文）
// 在 Zotero PDF 阅读器中注入“翻译 MinerU”按钮：
// 定位当前 PDF 附件对应的 V:\Zotero\llm-for-zotero-mineru\<attachmentId>\full.md，
// 用 DeepSeek（deepseek-v4-flash，OpenAI 兼容接口）把英文段落翻译为简体中文，
// 输出 <标题>.zh.md 到同一目录。公式/代码/图片/表格用占位符保护，不参与翻译。

var LlmForZoteroTranslator = (() => {
  "use strict";

  const PLUGIN_NAME = "LLM for Zotero Translator";
  const PREF_BRANCH = "extensions.llm-for-zotero-translator.";
  // 旧插件名（MinerU Markdown Translator）下的偏好分支：仅作兜底读取，
  // 保证改名后旧版本已配置的 API Key / 路径等设置不会丢失。
  const LEGACY_PREF_BRANCH = "extensions.mineru-markdown-translator.";
  const READER_BUTTON_ID = "llm-for-zotero-translator-reader-button";
  const FOLDER_BUTTON_ID = "llm-for-zotero-translator-folder-button";
  const READER_STYLE_ID = "llm-for-zotero-translator-reader-style";
  const ITEM_MENU_ID = "llm-for-zotero-translator-item-menu";
  const OPEN_LABELS = {
    folder: "打开 MinerU 文件夹",
    source: "打开 MinerU 原文",
    translation: "打开 MinerU 译文",
  };
  const TOOLS_MENU_ID = "llm-for-zotero-translator-tools-menu";
  const BUTTON_LABEL = "翻译 MinerU";
  const PLUGIN_ID = "llm-for-zotero-translator@cszr";
  const RENDER_TOOLBAR_PROBE_TIMEOUT = 25000;

  // 内置配置。可在「编辑 → 设置 → LLM for Zotero Translator」里管理，
  // 也可在 Zotero 偏好设置 extensions.llm-for-zotero-translator.* 中直接覆盖。
  const DEFAULTS = {
    mineruRoot: "V:\\Zotero\\llm-for-zotero-mineru", // parser_root
    // 安全：不再内置 API Key，请在设置面板里填写，否则点击翻译会提示缺少 API Key。
    apiKey: "",
    provider: "deepseek", // 见 PROVIDER_PRESETS
    baseUrl: "", // 留空则使用所选服务商的默认接口地址
    model: "deepseek-v4-flash", // remote_deepseek.model
    maxSegmentChars: 28000, // remote_deepseek.max_segment_chars
    timeout: 180000, // remote_deepseek.timeout = 180s
    retryCount: 3, // remote_deepseek.retry_count
    overwrite: false, // 已存在 .zh.md 时是否重翻
    skipReferences: true, // 跳过 References 章节
    thinkingDisabled: true, // extra_body.thinking.type = "disabled"
    maxTokens: 12000, // extra_body.max_tokens
  };

  // ---------------------------------------------------------------------------
  // AI 服务商预设
  //
  // 服务商的 id / label 与 llm-for-zotero 插件的「AI 服务商」保持一致，
  // 这样两个插件里选到的服务商名称完全相同。
  // 差别只在请求协议：本插件统一走 OpenAI 兼容的 /chat/completions，
  // 因此 apiBase 取的是各家同一个服务商的 OpenAI 兼容基址
  // （即 llm-for-zotero 各预设 matches 路径清单里列出的 /chat/completions 路径）。
  // ---------------------------------------------------------------------------
  const PROVIDER_PRESETS = [
    {
      id: "deepseek",
      label: "DeepSeek",
      apiBase: "https://api.deepseek.com",
      models: ["deepseek-v4-flash", "deepseek-chat", "deepseek-reasoner"],
      thinkingParam: true, // 支持 thinking:{type:"disabled"}
    },
    {
      id: "openai",
      label: "OpenAI",
      apiBase: "https://api.openai.com/v1",
      models: ["gpt-5.1", "gpt-5", "gpt-4.1", "gpt-4o", "gpt-4o-mini", "o4-mini"],
    },
    {
      id: "gemini",
      label: "Gemini",
      apiBase: "https://generativelanguage.googleapis.com/v1beta/openai",
      models: ["gemini-2.5-pro", "gemini-2.5-flash", "gemini-2.0-flash"],
    },
    {
      id: "anthropic",
      label: "Anthropic",
      apiBase: "https://api.anthropic.com/v1",
      models: ["claude-sonnet-4-5", "claude-opus-4-1", "claude-haiku-4-5"],
    },
    {
      id: "minimax",
      label: "MiniMax",
      apiBase: "https://api.minimax.io/v1",
      models: ["MiniMax-M2", "MiniMax-Text-01"],
    },
    {
      id: "glm",
      label: "GLM",
      // 智谱「编码套餐」的额度只在 coding 端点上生效：标准 api/paas/v4 会返回
      // 429/1113「余额不足或无可用资源包」，所以这里固定用 coding 端点
      apiBase: "https://open.bigmodel.cn/api/coding/paas/v4",
      // 旧默认地址：升级时用它把已保存的 baseUrl 迁移掉
      legacyApiBases: ["https://open.bigmodel.cn/api/paas/v4"],
      models: ["glm-5.3-flash", "glm-5.3", "glm-5.2", "glm-4.6"],
      thinkingParam: true,
    },
    {
      id: "grok",
      label: "Grok",
      apiBase: "https://api.x.ai/v1",
      models: ["grok-4", "grok-4-fast", "grok-3"],
    },
    {
      id: "qwen",
      label: "Qwen",
      apiBase: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      models: ["qwen3-max", "qwen-plus", "qwen-turbo"],
    },
    {
      id: "kimi",
      label: "Kimi",
      apiBase: "https://api.moonshot.ai/v1",
      models: ["kimi-k2-turbo-preview", "moonshot-v1-128k"],
    },
    {
      id: "mimo",
      label: "Xiaomi MiMo",
      apiBase: "https://api.xiaomimimo.com/v1",
      models: [],
    },
    {
      id: "siliconflow",
      label: "SiliconFlow",
      apiBase: "https://api.siliconflow.cn/v1",
      models: ["deepseek-ai/DeepSeek-V3", "Qwen/Qwen3-32B", "zai-org/GLM-4.5"],
    },
    {
      id: "opencode",
      label: "OpenCode Zen",
      apiBase: "https://opencode.ai/zen/v1",
      models: [],
    },
    {
      id: "ollama",
      label: "Ollama（本地）",
      apiBase: "http://localhost:11434/v1",
      models: ["qwen3", "llama3.2", "deepseek-r1"],
      requiresApiKey: false,
    },
    {
      id: "local_openai",
      label: "Local（OpenAI 兼容）",
      apiBase: "http://localhost:1234/v1",
      models: [],
      requiresApiKey: false,
    },
    {
      id: "custom",
      label: "自定义（Custom）",
      apiBase: "",
      models: [],
    },
  ];

  function getProviderPreset(id) {
    const key = String(id || "").trim();
    return (
      PROVIDER_PRESETS.find((preset) => preset.id === key) ||
      PROVIDER_PRESETS.find((preset) => preset.id === DEFAULTS.provider) ||
      PROVIDER_PRESETS[0]
    );
  }

  // 接口地址：用户填过就用用户的，否则用服务商预设值
  function resolveApiBase(providerId, prefBaseUrl) {
    const preset = getProviderPreset(providerId);
    const fromPref = String(prefBaseUrl || "").trim().replace(/\/+$/, "");
    if (fromPref) {
      return fromPref;
    }
    return String(preset.apiBase || "").replace(/\/+$/, "");
  }

  // 服务商默认地址改过之后，把偏好里存的旧默认值替换掉（只认预设声明的旧地址，
  // 不会覆盖用户自己填的自定义地址）
  function migrateLegacyApiBases() {
    const preset = getProviderPreset(getPref("provider", DEFAULTS.provider));
    const legacy = (preset.legacyApiBases || []).map((base) =>
      String(base || "").trim().replace(/\/+$/, ""));
    const current = String(getPref("baseUrl", DEFAULTS.baseUrl) || "").trim().replace(/\/+$/, "");
    if (current && legacy.includes(current)) {
      setPref("baseUrl", preset.apiBase);
      log("已把 " + preset.label + " 的旧接口地址迁移为 " + preset.apiBase);
    }
  }

  const state = {
    windows: new Map(),
    libraryMenuID: null,
    intervalID: null,
    busyKeys: new Set(),
    // 已确认「不支持关闭 thinking」的 服务商:模型，避免每次请求都先撞一次 400
    thinkingUnsupported: new Set(),
    // 最近一次请求失败的原因（翻译结束时展示给用户，而不是只写 debug 日志）
    lastRequestError: "",
  };

  // ---------------------------------------------------------------------------
  // 日志 / 提示 / 偏好
  // ---------------------------------------------------------------------------

  function log(message, error) {
    if (error) {
      Zotero.debug("[LLM for Zotero Translator] " + message + " :: " + error);
      return;
    }
    Zotero.debug("[LLM for Zotero Translator] " + message);
  }

  function notify(title, lines) {
    const messages = Array.isArray(lines) ? lines : [lines];
    try {
      const progress = new Zotero.ProgressWindow();
      progress.changeHeadline(title);
      for (const line of messages) {
        progress.addDescription(String(line));
      }
      progress.show();
      progress.startCloseTimer(6000);
      return;
    } catch (error) {
      log("ProgressWindow 不可用", error);
    }
    try {
      Zotero.alert(null, title, messages.join("\n"));
    } catch (error) {
      log("Zotero.alert 不可用", error);
    }
  }

  function getPref(name, fallbackValue) {
    // 先读新分支；读不到再回退到旧分支（LEGACY_PREF_BRANCH），避免改名丢配置。
    for (const branch of [PREF_BRANCH, LEGACY_PREF_BRANCH]) {
      try {
        const value = Zotero.Prefs.get(branch + name, true);
        if (value !== undefined && value !== null && value !== "") {
          return value;
        }
      } catch (_error) {}
    }
    return fallbackValue;
  }

  function getConfig() {
    const preset = getProviderPreset(getPref("provider", DEFAULTS.provider));
    return {
      mineruRoot: String(getPref("mineruRoot", DEFAULTS.mineruRoot)),
      apiKey: String(getPref("apiKey", DEFAULTS.apiKey)),
      provider: preset.id,
      providerLabel: preset.label,
      requiresApiKey: preset.requiresApiKey !== false,
      usesThinkingParam: !!preset.thinkingParam, // 只有部分服务商支持 thinking 参数
      baseUrl: resolveApiBase(preset.id, getPref("baseUrl", DEFAULTS.baseUrl)),
      model: String(getPref("model", DEFAULTS.model)),
      maxSegmentChars: Number(getPref("maxSegmentChars", DEFAULTS.maxSegmentChars)) || DEFAULTS.maxSegmentChars,
      timeout: Number(getPref("timeout", DEFAULTS.timeout)) || DEFAULTS.timeout,
      retryCount: Number(getPref("retryCount", DEFAULTS.retryCount)) || DEFAULTS.retryCount,
      overwrite: !!getPref("overwrite", DEFAULTS.overwrite),
      skipReferences: !!getPref("skipReferences", DEFAULTS.skipReferences),
      thinkingDisabled: !!getPref("thinkingDisabled", DEFAULTS.thinkingDisabled),
      maxTokens: Number(getPref("maxTokens", DEFAULTS.maxTokens)) || DEFAULTS.maxTokens,
    };
  }

  // ---------------------------------------------------------------------------
  // 文件系统
  // ---------------------------------------------------------------------------

  function joinPath(basePath, childName) {
    return String(basePath || "").replace(/[\\/]+$/, "") + "\\" + String(childName || "");
  }

  async function readTextFile(path) {
    return String(await Zotero.File.getContentsAsync(path));
  }

  async function writeTextFile(path, text) {
    await Zotero.File.putContentsAsync(path, text);
  }

  // ---------------------------------------------------------------------------
  // 翻译核心：占位符保护 + 分块（移植自 translate_zotero_markdown.py）
  // ---------------------------------------------------------------------------

  const CODE_BLOCK_RE = /```[\s\S]*?```/g;
  const INLINE_CODE_RE = /`[^`\n]+`/g;
  const BLOCK_MATH_RE = /\$\$[\s\S]*?\$\$/g;
  const INLINE_MATH_RE = /\$[^\$\n][^\n]*?\$|\$[^\$\n]\$/g;
  const LATEX_ENV_RE = /\\begin\{(?:equation\*?|align\*?|aligned|gather\*?|multline\*?|cases|array|matrix|bmatrix|pmatrix|vmatrix|Vmatrix|smallmatrix)\}[\s\S]*?\\end\{(?:equation\*?|align\*?|aligned|gather\*?|multline\*?|cases|array|matrix|bmatrix|pmatrix|vmatrix|Vmatrix|smallmatrix)\}/g;
  const IMAGE_RE = /!\[[^\]]*\]\([^)]*\)/g;
  const HTML_FIGURE_RE = /<figure\b[^>]*?>[\s\S]*?<\/figure>/gi;
  const HTML_TABLE_RE = /<table\b[^>]*?>[\s\S]*?<\/table>/gi;
  const HTML_IMAGE_RE = /<img\b[^>]*?>/gi;
  const MD_TABLE_RE = /^(?:\|.*\|[ \t]*\r?\n?){2,}/gm;
  const PLACEHOLDER_RE = /__(?:CODE|INLINECODE|BLOCKMATH|MATHENV|MATH|IMAGE|HTMLIMAGE|FIGURE|TABLE)_\d{4}__/;

  function replaceWithPlaceholders(content, pattern, bucket, prefix) {
    let index = 0;
    return String(content).replace(pattern, (match) => {
      const key = "__" + prefix + "_" + String(index).padStart(4, "0") + "__";
      bucket[key] = match;
      index += 1;
      return key;
    });
  }

  function protectSpecialContent(content) {
    const bucket = {};
    let text = String(content || "");
    text = replaceWithPlaceholders(text, CODE_BLOCK_RE, bucket, "CODE");
    text = replaceWithPlaceholders(text, INLINE_CODE_RE, bucket, "INLINECODE");
    text = replaceWithPlaceholders(text, BLOCK_MATH_RE, bucket, "BLOCKMATH");
    text = replaceWithPlaceholders(text, INLINE_MATH_RE, bucket, "MATH");
    text = replaceWithPlaceholders(text, LATEX_ENV_RE, bucket, "MATHENV");
    text = replaceWithPlaceholders(text, HTML_FIGURE_RE, bucket, "FIGURE");
    text = replaceWithPlaceholders(text, HTML_TABLE_RE, bucket, "TABLE");
    text = replaceWithPlaceholders(text, MD_TABLE_RE, bucket, "TABLE");
    text = replaceWithPlaceholders(text, IMAGE_RE, bucket, "IMAGE");
    text = replaceWithPlaceholders(text, HTML_IMAGE_RE, bucket, "HTMLIMAGE");
    return { text, bucket };
  }

  function restoreSpecialContent(content, bucket) {
    let restored = String(content || "");
    // 让模型拼接到文字两侧的块级占位符单独成行
    const blockKeys = Object.keys(bucket).filter((key) => {
      const value = bucket[key];
      return /^(?:__BLOCKMATH_|__TABLE_|__FIGURE_|__HTMLIMAGE_)/.test(key) || String(value).trim().startsWith("$$");
    });
    if (blockKeys.length) {
      const pattern = "(?:" + blockKeys.map((key) => key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") + ")";
      restored = restored.replace(new RegExp("([^\\r\\n])(" + pattern + ")", "g"), "$1\n$2");
      restored = restored.replace(new RegExp("(" + pattern + ")([^\\r\\n])", "g"), "$1\n$2");
    }
    for (const [key, value] of Object.entries(bucket)) {
      restored = restored.split(key).join(value);
    }
    return restored;
  }

  function isEnglish(text) {
    const sample = String(text || "").trim();
    if (!sample) {
      return false;
    }
    const chinese = (sample.match(/[一-鿿]/g) || []).length;
    const latin = (sample.match(/[A-Za-z]/g) || []).length;
    return latin > 0 && latin >= chinese * 2;
  }

  function splitTextForTranslation(text, maxChars) {
    if (text.length <= maxChars) {
      return [text];
    }
    const chunks = [];
    let current = "";
    for (const line of text.split(/(?<=\n)/)) {
      if (line.length > maxChars) {
        if (current) {
          chunks.push(current);
          current = "";
        }
        for (let i = 0; i < line.length; i += maxChars) {
          chunks.push(line.slice(i, i + maxChars));
        }
        continue;
      }
      if (current && current.length + line.length > maxChars) {
        chunks.push(current);
        current = line;
      } else {
        current += line;
      }
    }
    if (current) {
      chunks.push(current);
    }
    return chunks;
  }

  function splitMarkdownTextBlocks(part, maxChars) {
    const blocks = [];
    let currentLines = [];
    const flush = () => {
      if (!currentLines.length) {
        return;
      }
      const text = currentLines.join("");
      for (const chunk of splitTextForTranslation(text, maxChars)) {
        blocks.push({ kind: "text", content: chunk, role: "body" });
      }
      currentLines = [];
    };

    for (const line of part.split(/(?<=\n)/)) {
      if (/^\s{0,3}#{1,6}\s+/.test(line)) {
        flush();
        blocks.push({ kind: "text", content: line, role: "heading" });
        continue;
      }
      if (/^\s*__BLOCKMATH_\d{4}__\s*$/.test(line)) {
        flush();
        blocks.push({ kind: "blockmath", content: line, role: "body" });
        continue;
      }
      currentLines.push(line);
    }
    flush();
    if (!blocks.length && part) {
      for (const chunk of splitTextForTranslation(part, maxChars)) {
        blocks.push({ kind: "text", content: chunk, role: "body" });
      }
    }
    return blocks;
  }

  const FILLER_ONLY_RE = new RegExp(
    "^(?:__(?:CODE|INLINECODE|BLOCKMATH|MATHENV|MATH|IMAGE|HTMLIMAGE|FIGURE|TABLE)_\\d{4}__" +
    "|[#>*\\-+0-9.\\[\\](){}\n:;,!?\"'\\u201C\\u201D\\u3001\\u3002\\uFF0C\\uFF1B\\uFF1A\\uFF01\\uFF1F]|\\s)+$"
  );

  function shouldTranslateBlock(text) {
    const stripped = String(text || "").trim();
    if (!stripped) {
      return false;
    }
    if (FILLER_ONLY_RE.test(stripped)) {
      return false;
    }
    if (PLACEHOLDER_RE.test(stripped)) {
      const visible = stripped.replace(new RegExp(PLACEHOLDER_RE.source, "g"), "");
      if (!visible.trim()) {
        return false;
      }
    }
    if (/^\[[0-9]+\]\s+/.test(stripped)) {
      return false;
    }
    return isEnglish(stripped);
  }

  function splitBlocksByParagraph(content, maxChars) {
    const blocks = [];
    for (const part of String(content).split(/(\n\s*\n)/)) {
      if (!part) {
        continue;
      }
      if (/^\n\s*\n$/.test(part)) {
        blocks.push({ kind: "passthrough", content: part, role: "separator" });
        continue;
      }
      for (const block of splitMarkdownTextBlocks(part, maxChars)) {
        if (block.kind === "blockmath") {
          blocks.push({ kind: "passthrough", content: block.content, role: "body" });
          continue;
        }
        blocks.push({
          kind: shouldTranslateBlock(block.content) ? "translate" : "passthrough",
          content: block.content,
          role: block.role || "body",
        });
      }
    }
    return blocks;
  }

  const HEADING_RE = /^(#{1,6})\s+(.+?)\s*$/gm;

  function splitSections(content) {
    const matches = [];
    let match;
    HEADING_RE.lastIndex = 0;
    while ((match = HEADING_RE.exec(content)) !== null) {
      matches.push({ index: match.index, level: match[1].length, heading: match[2].trim() });
    }
    if (!matches.length) {
      return [{ heading: "Document", content }];
    }
    const sections = [];
    if (matches[0].index > 0) {
      const preface = content.slice(0, matches[0].index);
      if (preface.trim()) {
        sections.push({ heading: "Front Matter", content: preface });
      }
    }
    const stack = [];
    for (let i = 0; i < matches.length; i += 1) {
      const item = matches[i];
      while (stack.length >= item.level) {
        stack.pop();
      }
      stack.push(item.heading);
      const end = i + 1 < matches.length ? matches[i + 1].index : content.length;
      sections.push({
        heading: stack.join(" > "),
        content: content.slice(item.index, end),
      });
    }
    return sections;
  }

  function isReferenceSection(section) {
    const text = String(section.heading || "").trim().toLowerCase();
    if (!text) {
      return false;
    }
    const lastPart = text.split(">").pop().trim().replace(/^[0-9.\s]+/, "");
    return lastPart === "references" || lastPart === "reference" || lastPart === "bibliography";
  }

  function enforceHeadingLineBreaks(text) {
    if (!text || text.indexOf("#") === -1) {
      return text;
    }
    let normalized = String(text).replace(/(?<!\n)(\s*)(#{1,6}\s+)/g, "\n$2");
    normalized = normalized.replace(/(^|\n)(#{1,6}\s+[^\n]+)(?!\n)/g, "$1$2\n");
    return normalized;
  }

  function normalizeBlockBoundary(text, role, prevText, prevRole) {
    let normalized = enforceHeadingLineBreaks(text || "");
    if (!normalized) {
      return normalized;
    }
    if (role === "heading" && prevText && !/\r?\n$/.test(prevText)) {
      normalized = "\n" + normalized.replace(/^[\r\n]+/, "");
    }
    if (prevRole === "heading" && prevText && !/\r?\n$/.test(prevText) && !/^[\r\n]/.test(normalized)) {
      normalized = "\n" + normalized;
    }
    return normalized;
  }

  function stripThinkingOutput(text) {
    return String(text || "")
      .replace(/<think>[\s\S]*?<\/think>/gi, "")
      .replace(/<thinking>[\s\S]*?<\/thinking>/gi, "")
      .trim();
  }

  const TRANSLATION_ERROR_MARKER = "[引擎翻译问题]";

  function buildFailedTranslationText(text) {
    const stripped = String(text || "").trim();
    if (!stripped) {
      return TRANSLATION_ERROR_MARKER;
    }
    const heading = stripped.match(/^(#{1,6}\s+)(.*)$/);
    if (heading) {
      return heading[1] + TRANSLATION_ERROR_MARKER;
    }
    const list = String(text).match(/^(\s*[-*+]\s+)/);
    if (list) {
      return list[1] + TRANSLATION_ERROR_MARKER;
    }
    const ordered = String(text).match(/^(\s*\d+[.)]\s+)/);
    if (ordered) {
      return ordered[1] + TRANSLATION_ERROR_MARKER;
    }
    return TRANSLATION_ERROR_MARKER;
  }

  // ---------------------------------------------------------------------------
  // 翻译请求（OpenAI 兼容 /chat/completions；服务商与模型在「编辑 → 设置」里选择）
  // ---------------------------------------------------------------------------

  function fetchWithTimeout(url, options, timeoutMs) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error("请求超时（" + Math.round(timeoutMs / 1000) + "s）：" + url));
      }, timeoutMs);
      fetch(url, options).then(
        (response) => {
          clearTimeout(timer);
          resolve(response);
        },
        (error) => {
          clearTimeout(timer);
          reject(error);
        },
      );
    });
  }

  function maskApiKey(apiKey) {
    const key = String(apiKey || "");
    if (key.length <= 10) {
      return key.slice(0, 2) + "***";
    }
    return key.slice(0, 6) + "***" + key.slice(-4);
  }

  function buildRequestHeaders(config) {
    const headers = { "Content-Type": "application/json", Accept: "application/json" };
    // 本地服务商（Ollama / LM Studio 等）通常不需要 API Key，此时不发 Authorization
    if (config.apiKey) {
      headers.Authorization = "Bearer " + config.apiKey;
    }
    return headers;
  }

  // 从错误响应里取人能看懂的原因（各家结构大同小异）
  function parseErrorPayload(rawText) {
    try {
      const payload = JSON.parse(rawText);
      return String(payload?.error?.message || payload?.message || rawText || "").trim();
    } catch (_error) {
      return String(rawText || "").trim();
    }
  }

  async function requestChatCompletion(messages, config) {
    const url = config.baseUrl + "/chat/completions";
    const modelKey = config.provider + ":" + config.model;
    // 两种参数自适应各自最多触发一次（去 thinking / 降 max_tokens），
    // 因此 attempt-=1 不会导致无限循环
    let thinking =
      config.thinkingDisabled &&
      config.usesThinkingParam &&
      !state.thinkingUnsupported.has(modelKey);
    let maxTokens = config.maxTokens;

    const buildBody = () => {
      const body = {
        model: config.model,
        temperature: 0.1,
        messages,
        stream: false,
        max_tokens: maxTokens,
      };
      // thinking 参数只有部分服务商的兼容接口支持；有的模型（如 glm-5.3-flash）
      // 本身就是「始终思考」，传 disabled 会被直接拒绝（HTTP 400 / code 1210）
      if (thinking) {
        body.thinking = { type: "disabled" };
      }
      return body;
    };

    let lastError = null;
    for (let attempt = 0; attempt < config.retryCount; attempt += 1) {
      try {
        const response = await fetchWithTimeout(
          url,
          {
            method: "POST",
            headers: buildRequestHeaders(config),
            body: JSON.stringify(buildBody()),
          },
          config.timeout,
        );

        const rawText = await response.text();
        if (!response.ok) {
          const detail = parseErrorPayload(rawText);
          if (response.status === 400 && /thinking|思考/i.test(detail) && thinking) {
            thinking = false;
            state.thinkingUnsupported.add(modelKey);
            log("该模型不接受关闭 thinking，改为不发送该参数：" + modelKey);
            attempt -= 1; // 自适应调整不占用重试次数
            continue;
          }
          if (
            response.status === 400 &&
            /max_tokens|max output|输出长度/i.test(detail) &&
            maxTokens > 4096
          ) {
            maxTokens = 4096;
            log("max_tokens 被拒绝，降为 4096 重试：" + modelKey);
            attempt -= 1;
            continue;
          }
          const error = new Error(
            "HTTP " + response.status + ": " + detail +
              "\nModel: " + config.model +
              "\nAPI Key: " + maskApiKey(config.apiKey),
          );
          error.status = response.status;
          error.detail = detail;
          throw error;
        }

        let payload;
        try {
          payload = JSON.parse(rawText);
        } catch (_error) {
          throw new Error("响应不是合法 JSON：" + rawText.slice(0, 200));
        }
        const message = payload.choices?.[0]?.message;
        let content = message?.content;
        if (Array.isArray(content)) {
          content = content
            .map((item) => (typeof item === "string" ? item : item?.text || ""))
            .join("");
        }
        const text = stripThinkingOutput(String(content || ""));
        if (!text) {
          throw new Error("空响应：" + rawText.slice(0, 300));
        }
        state.lastRequestError = "";
        return text;
      } catch (error) {
        lastError = error;
        state.lastRequestError = error.detail || String(error.message || error).split("\n")[0];
        log("翻译请求失败（第 " + (attempt + 1) + " 次）", error);
      }
    }
    throw lastError || new Error("翻译请求失败");
  }

  const SYSTEM_PROMPT =
    "翻译英文 markdown 为简体中文，只输出最终译文。禁止解释、分析、推理、思维过程和<think>内容。";

  function buildTranslationPrompt(text) {
    return (
      "翻译如下英文 markdown 为简体中文。" +
      "只输出最终译文，不要解释，不要展示思维过程，不要输出任何分析、推理、<think>或<thinking>内容，" +
      "并保持 markdown 结构与占位符不变：\n\n" +
      text
    );
  }

  async function translateSegment(text, config, cache) {
    if (cache.has(text)) {
      return cache.get(text);
    }
    const messages = [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: buildTranslationPrompt(text) },
    ];
    let translated = null;
    let failed = false;
    try {
      translated = await requestChatCompletion(messages, config);
    } catch (error) {
      log("分段翻译失败，使用占位译文", error);
      translated = buildFailedTranslationText(text);
      failed = true;
    }
    if (!translated || !translated.trim()) {
      translated = buildFailedTranslationText(text);
      failed = true;
    }
    const result = { text: translated, failed };
    cache.set(text, result);
    return result;
  }

  // ---------------------------------------------------------------------------
  // 整篇翻译编排
  // ---------------------------------------------------------------------------

  function extractTitle(content) {
    const match = String(content).match(/^#\s+(.+)$/m);
    return match ? match[1].trim() : "Untitled_Paper";
  }

  function sanitizeFilename(title) {
    const sanitized = String(title)
      .replace(new RegExp('[<>:"/\\\\|?*\\u0000-\\u001f]+', "g"), "_")
      .trim();
    return sanitized.slice(0, 150) || "Untitled_Paper";
  }

  async function translateMarkdown(content, config, onProgress) {
    if (!isEnglish(content)) {
      return { text: content, translatedSegments: 0, failedSegments: 0, skipped: true };
    }
    const { text: protectedText, bucket } = protectSpecialContent(content);
    const sections = splitSections(protectedText);
    const cache = new Map();
    const outputParts = [];
    let translatedSegments = 0;
    let failedSegments = 0;
    let lastRole = null;

    for (let s = 0; s < sections.length; s += 1) {
      const section = sections[s];
      let sectionOutput;
      if (config.skipReferences && isReferenceSection(section)) {
        sectionOutput = section.content;
      } else {
        const blocks = splitBlocksByParagraph(section.content, config.maxSegmentChars);
        const parts = [];
        let prevText = "";
        let prevRole = null;
        for (const block of blocks) {
          let out;
          if (block.kind === "translate") {
            const segment = await translateSegment(block.content, config, cache);
            out = segment.text;
            translatedSegments += 1;
            if (segment.failed) {
              failedSegments += 1;
            }
            if (onProgress) {
              onProgress(translatedSegments, s + 1, sections.length);
            }
          } else {
            out = block.content;
          }
          out = normalizeBlockBoundary(out, block.role, prevText, prevRole);
          parts.push(out);
          prevText = out;
          prevRole = block.role;
        }
        sectionOutput = parts.join("");
      }
      outputParts.push(restoreSpecialContent(sectionOutput, bucket));
      lastRole = null;
    }
    return { text: outputParts.join(""), translatedSegments, failedSegments, skipped: false };
  }

  // ---------------------------------------------------------------------------
  // Zotero 条目 / 阅读器集成
  // ---------------------------------------------------------------------------

  function isPDFAttachment(item) {
    if (!item) {
      return false;
    }
    try {
      if (typeof item.isPDFAttachment === "function" && item.isPDFAttachment()) {
        return true;
      }
    } catch (_error) {}
    const contentType = String(item.attachmentContentType || "").toLowerCase();
    return contentType === "application/pdf" ||
      String(item.attachmentFilename || "").toLowerCase().endsWith(".pdf");
  }

  async function getPDFAttachmentsFromItem(item) {
    if (!item) {
      return [];
    }
    if (typeof item.isAttachment === "function" && item.isAttachment()) {
      return isPDFAttachment(item) ? [item] : [];
    }
    if (!(typeof item.isRegularItem === "function" && item.isRegularItem())) {
      return [];
    }
    const attachmentIDs = typeof item.getAttachments === "function" ? item.getAttachments() : [];
    if (!attachmentIDs.length) {
      return [];
    }
    const attachments = await Zotero.Items.getAsync(attachmentIDs);
    return attachments.filter((attachment) => isPDFAttachment(attachment));
  }

  async function getReaderItem(reader) {
    if (!reader) {
      return null;
    }
    if (reader.item) {
      return reader.item;
    }
    if (reader._item) {
      return reader._item;
    }
    const itemID = reader.itemID || reader._itemID;
    if (itemID) {
      try {
        return await Zotero.Items.getAsync(itemID);
      } catch (error) {
        log("读取阅读器条目失败", error);
      }
    }
    return null;
  }

  function mineruPaths(root, attachment) {
    const workdir = joinPath(root, String(attachment.id));
    return { workdir, mdPath: joinPath(workdir, "full.md") };
  }

  function translationPath(workdir, title) {
    return joinPath(workdir, sanitizeFilename(title) + ".zh.md");
  }

  async function translateAttachment(attachment, config, onProgress) {
    const { workdir, mdPath } = mineruPaths(config.mineruRoot, attachment);
    log("检查 MinerU 文件: " + mdPath + " (附件ID=" + attachment.id + ")");
    if (!fileExists(mdPath)) {
      throw new Error(
        "未找到 MinerU 解析文件：\n" + mdPath +
        "\n请确认：1) llm-for-zotero 已解析过该 PDF；2) 缓存目录名就是附件ID " + attachment.id + "。"
      );
    }
    const content = await readTextFile(mdPath);
    if (!isEnglish(content)) {
      return { status: "skipped", reason: "内容不是英文", dir: workdir };
    }
    const title = extractTitle(content);
    const outputPath = translationPath(workdir, title);
    if (!config.overwrite && fileExists(outputPath)) {
      return { status: "exists", reason: "译文已存在", output: outputPath, dir: workdir };
    }

    await writeTextFile(outputPath, ""); // 先建空文件，异常时也能看到进度
    const result = await translateMarkdown(content, config, onProgress);
    // 全部失败时不落盘：避免生成一份满是 [引擎翻译问题] 的 .zh.md
    if (result.translatedSegments > 0 && result.failedSegments >= result.translatedSegments) {
      return {
        status: "failed",
        title,
        dir: workdir,
        translatedSegments: result.translatedSegments,
        failedSegments: result.failedSegments,
        reason: "全部 " + result.failedSegments + " 段失败：" + (state.lastRequestError || "请求失败"),
      };
    }
    await writeTextFile(outputPath, result.text);
    return {
      status: "done",
      title,
      output: outputPath,
      dir: workdir,
      translatedSegments: result.translatedSegments,
      failedSegments: result.failedSegments,
    };
  }

  // Zotero.File.pathToFile 将路径转为 nsIFile，不创建文件。
  function fileExists(path) {
    try {
      const file = Zotero.File.pathToFile(path);
      return file.exists() && file.isFile();
    } catch (error) {
      log("fileExists 检测失败: " + path, error);
      return false;
    }
  }

  async function findTranslation(workdir, mdPath) {
    const candidates = [];
    await Zotero.File.iterateDirectory(workdir, (entry) => {
      if (!entry.isDir && /\.zh\.md$/i.test(entry.name)) {
        candidates.push(entry.path);
      }
    });
    // 兼容改过文件名或只保留了译文的旧目录。
    if (!candidates.length) {
      throw new Error("尚未找到译文，请先翻译该 PDF。\n" + workdir);
    }
    if (candidates.length === 1) {
      return candidates[0];
    }
    if (fileExists(mdPath)) {
      const expected = translationPath(workdir, extractTitle(await readTextFile(mdPath)));
      if (fileExists(expected)) {
        return expected;
      }
    }
    return null;
  }

  async function openMineru(itemOrPromise, target) {
    try {
      const attachments = await getPDFAttachmentsFromItem(await itemOrPromise);
      if (!attachments.length) {
        throw new Error("请选中一个 PDF 附件或其父条目。");
      }
      const root = getPref("mineruRoot", DEFAULTS.mineruRoot);
      const paths = attachments.map(attachment => mineruPaths(root, attachment));
      const available = paths.filter(({ workdir }) => {
        const dir = Zotero.File.pathToFile(workdir);
        return dir.exists() && dir.isDirectory();
      });
      if (!available.length) {
        throw new Error("未找到 MinerU 文件夹，请检查根目录设置或先解析 PDF。\n" +
          paths.map(p => p.workdir).join("\n"));
      }
      if (available.length > 1) {
        throw new Error("该文献有多个已解析的 PDF，请展开文献，右键选择具体的 PDF 附件。");
      }

      const { workdir, mdPath } = available[0];
      let path = workdir;
      if (target === "source") {
        if (!fileExists(mdPath)) {
          throw new Error("未找到 MinerU 原文，请检查解析结果。\n" + mdPath);
        }
        path = mdPath;
      } else if (target === "translation") {
        path = await findTranslation(workdir, mdPath);
        if (!path) {
          notify("找到多份译文", "无法按原文标题确定译文，请在文件夹中选择。");
          path = workdir;
        } else if (!fileExists(path) || !Zotero.File.pathToFile(path).fileSize) {
          throw new Error("译文为空或不可用，请检查翻译进度或重新翻译。\n" + path);
        }
      }
      await Zotero.launchFile(path);
    } catch (error) {
      notify(OPEN_LABELS[target] + "失败", error.message || String(error));
      log(OPEN_LABELS[target] + "失败", error);
    }
  }

  async function runTranslation(item, button) {
    const config = getConfig();
    if (config.requiresApiKey && !config.apiKey) {
      notify(
        "MinerU 翻译",
        "缺少 API Key：请打开 编辑 → 设置 → LLM for Zotero Translator 填写，" +
          "或直接设置偏好 " + PREF_BRANCH + "apiKey",
      );
      return null;
    }
    state.lastRequestError = "";

    const attachments = await getPDFAttachmentsFromItem(item);
    if (!attachments.length) {
      notify("MinerU 翻译", "当前条目没有 PDF 附件。");
      return null;
    }

    const results = [];
    for (const attachment of attachments) {
      const busyKey = String(attachment.id);
      if (state.busyKeys.has(busyKey)) {
        continue;
      }
      state.busyKeys.add(busyKey);
      setButtonState(button, true, "翻译中...");
      try {
        const result = await translateAttachment(attachment, config, (segments, section, totalSections) => {
          setButtonState(button, true, "翻译中 " + segments + " 段 (" + section + "/" + totalSections + ")");
        });
        results.push(result);
      } catch (error) {
        notify("MinerU 翻译失败", error.message || String(error));
        log("翻译失败", error);
      } finally {
        state.busyKeys.delete(busyKey);
        setButtonState(button, false);
      }
    }

    if (results.length) {
      const lines = results.map((result) => {
        if (result.status === "done") {
          let line = (result.title || "附件 " + result.dir) +
            "：已生成译文（" + result.translatedSegments + " 段）";
          if (result.failedSegments) {
            line += "，其中 " + result.failedSegments + " 段失败";
          }
          return line;
        }
        return (result.title || "附件 " + result.dir) + "：" + (result.reason || result.status);
      });
      const failedTotal = results.reduce(
        (sum, result) => sum + (result.failedSegments || 0),
        0,
      );
      if (failedTotal && state.lastRequestError) {
        lines.push("失败原因（" + config.providerLabel + " / " + config.model + "）：" + state.lastRequestError);
      }
      const allFailed = results.every((result) => result.status === "failed");
      notify(allFailed ? "MinerU 翻译失败" : "MinerU 翻译完成", lines);
    }
    return results;
  }

  async function translateFromReader(reader, button) {
    const item = await getReaderItem(reader);
    if (!item) {
      notify("MinerU 翻译", "无法识别当前阅读器对应的条目。");
      return null;
    }
    return runTranslation(item, button);
  }

  // ---------------------------------------------------------------------------
  // 阅读器按钮注入与菜单
  // ---------------------------------------------------------------------------

  // 进度文案尽量短：工具栏右侧空间有限，按钮不能无限变宽
  function setButtonState(button, busy, label) {
    if (!button) {
      return;
    }
    button.disabled = !!busy;
    button.textContent = label || BUTTON_LABEL;
    button.title = busy
      ? "MinerU 翻译进行中：" + (label || BUTTON_LABEL)
      : "翻译当前 PDF 对应的 MinerU Markdown 为简体中文";
  }

  function ensureReaderStyle(doc) {
    if (doc.getElementById(READER_STYLE_ID)) {
      return;
    }
    const style = doc.createElement("style");
    style.id = READER_STYLE_ID;
    // Zotero 10 的 .toolbar 是窗口拖动区，插件按钮和图标都必须排除拖动。
    // 沿用 .toolbar-button 的主题色、尺寸和悬停样式，仅为文字和进度留宽度。
    style.textContent = [
      ".llm-for-zotero-translator-section { display: flex; align-items: center; gap: 3px; }",
      "#" + READER_BUTTON_ID + ", #" + FOLDER_BUTTON_ID + " { -moz-window-dragging: no-drag; }",
      "#" + FOLDER_BUTTON_ID + " svg { pointer-events: none; }",
      "#" + READER_BUTTON_ID + " {",
      "  display: block;",
      "  width: auto;",
      "  min-width: 0;",
      "  max-width: 150px;",
      "  padding-inline: 6px;",
      "  overflow: hidden;",
      "  text-overflow: ellipsis;",
      "  white-space: nowrap;",
      "  font: inherit;",
      "}",
    ].join("\n");
    doc.head.appendChild(style);
  }

  function getReaderDocument(reader) {
    const candidates = [
      reader?._iframeWindow?.document,
      reader?._iframe?.contentDocument,
      reader?._iframe?.contentWindow?.document,
      reader?.iframe?.contentDocument,
      reader?.iframe?.contentWindow?.document,
      reader?._window?.document,
      reader?.window?.document,
    ];
    return candidates.find((doc) => doc?.body && doc?.head) || null;
  }

  // Zotero 阅读器工具栏（React）右侧分组的真实结构：
  //   .toolbar > .end > .custom-sections > .section*  ->  之后才是 Zotero 自带按钮
  // React 组件 CustomSections 在挂载时会派发 "customEvent"（detail.type = "renderToolbar"），
  // 外部插件通过 Zotero.Reader.registerEventListener("renderToolbar", …) 拿到
  // { reader, doc, params, append }，其中 append 只能在该事件回调里同步调用，
  // 它会把节点放进 .custom-sections —— 这条路是 Zotero 官方给插件预留的工具栏位置。
  function getCustomSectionsContainer(doc) {
    return doc.querySelector(".toolbar .end .custom-sections") || null;
  }

  function bindReaderAction(button, action) {
    button.classList.add("toolbar-button");
    // 使用与阅读器内置按钮一致的 click，保留键盘激活，忽略双击的第二次。
    button.addEventListener("click", event => {
      if (button.disabled || event.button > 0 || event.detail > 1) {
        return;
      }
      return action();
    });
  }

  function createReaderButton(doc, reader) {
    const button = doc.createElement("button");
    button.id = READER_BUTTON_ID;
    button.type = "button";
    button.textContent = BUTTON_LABEL;
    button.title = "翻译当前 PDF 对应的 MinerU Markdown 为简体中文";
    bindReaderAction(button, async () => {
      try {
        await translateFromReader(reader, button);
      } catch (error) {
        log("阅读器翻译失败", error);
      }
    });
    return button;
  }

  function createReaderSection(doc, reader) {
    const section = doc.createElement("div");
    section.className = "section llm-for-zotero-translator-section";
    section.appendChild(createReaderButton(doc, reader));
    if (reader?.type && reader.type !== "pdf") {
      return section;
    }

    const folder = doc.createElement("button");
    folder.id = FOLDER_BUTTON_ID;
    folder.type = "button";
    folder.title = OPEN_LABELS.folder;
    folder.setAttribute("aria-label", OPEN_LABELS.folder);
    const ns = "http://www.w3.org/2000/svg";
    const icon = doc.createElementNS(ns, "svg");
    icon.setAttribute("width", "18");
    icon.setAttribute("height", "18");
    icon.setAttribute("viewBox", "0 0 24 24");
    icon.setAttribute("aria-hidden", "true");
    const outline = doc.createElementNS(ns, "path");
    outline.setAttribute("d", "M3 19V5a1 1 0 0 1 1-1h6l2 3h8a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1ZM3 10h18");
    outline.setAttribute("fill", "none");
    outline.setAttribute("stroke", "currentColor");
    outline.setAttribute("stroke-width", "1.8");
    outline.setAttribute("stroke-linejoin", "round");
    icon.appendChild(outline);
    folder.appendChild(icon);
    bindReaderAction(folder, () => openMineru(getReaderItem(reader), "folder"));
    section.appendChild(folder);
    return section;
  }

  // 挂到指定文档（阅读器内部文档）的工具栏右侧；只在确认存在官方
  // .custom-sections 时才插入，避免落到错误容器里造成“位置偏移”
  function injectIntoDocument(doc, reader) {
    if (!doc || !doc.querySelector) {
      return false;
    }
    ensureReaderStyle(doc);
    if (doc.getElementById(READER_BUTTON_ID)) {
      return true;
    }
    const container = getCustomSectionsContainer(doc);
    if (!container) {
      return false;
    }
    // 与 renderToolbar 事件路径保持同一结构：.custom-sections > .section > button
    container.insertBefore(createReaderSection(doc, reader), container.firstChild);
    return true;
  }

  function injectReaderButton(reader) {
    const doc = getReaderDocument(reader);
    if (!doc) {
      return false;
    }
    return injectIntoDocument(doc, reader);
  }

  // 阅读器刚打开时工具栏可能还没渲染，短轮询等它出现（不占全局定时器）
  function waitAndInject(reader, timeoutMs) {
    const deadline = Date.now() + (timeoutMs || RENDER_TOOLBAR_PROBE_TIMEOUT);
    const attempt = () => {
      if (injectReaderButton(reader)) {
        return;
      }
      if (Date.now() < deadline) {
        setTimeout(attempt, 300);
      }
    };
    attempt();
  }

  // "renderToolbar" 事件的 doc 即阅读器内部文档，append 直接写入 .custom-sections
  function onRenderToolbar(event) {
    try {
      const { reader, doc, append } = event || {};
      if (!doc || typeof append !== "function" || doc.getElementById(READER_BUTTON_ID)) {
        return;
      }
      ensureReaderStyle(doc);
      // 与 Zotero 自带的自定义按钮保持一致：外面再包一层 .section
      append(createReaderSection(doc, reader));
    } catch (error) {
      log("处理 renderToolbar 事件失败", error);
    }
  }

  function getReaderInstances() {
    try {
      if (typeof Zotero.Reader?.getInstances === "function") {
        return Zotero.Reader.getInstances();
      }
    } catch (error) {
      log("获取 Reader 实例失败", error);
    }
    if (Array.isArray(Zotero.Reader?._readers)) {
      return Zotero.Reader._readers;
    }
    return [];
  }

  // 轮询只用于兜底：插件在阅读器已经打开之后才启动，
  // 或 React 重新挂载工具栏时，事件已经错过了。
  // 工具栏还没渲染的阅读器交给 onRenderToolbar / waitAndInject。
  function scanReaders() {
    for (const reader of getReaderInstances()) {
      try {
        injectReaderButton(reader);
      } catch (error) {
        log("注入阅读器按钮失败", error);
      }
    }
  }

  function selectedItemsContainPDF(items) {
    try {
      return items.some((item) => {
        if (!item) {
          return false;
        }
        if (typeof item.isAttachment === "function" && item.isAttachment()) {
          return isPDFAttachment(item);
        }
        if (typeof item.isRegularItem === "function" && item.isRegularItem()) {
          const attachmentIDs = typeof item.getAttachments === "function" ? item.getAttachments() : [];
          if (!attachmentIDs.length) {
            return false;
          }
          try {
            return Zotero.Items.get(attachmentIDs).some(isPDFAttachment);
          } catch (_error) {
            // 附件尚未载入时保留入口，点击后由 getAsync 确认类型。
            return true;
          }
        }
        return false;
      });
    } catch (error) {
      return false;
    }
  }

  async function translateSelectedItems(items) {
    if (!items.length) {
      notify("MinerU 翻译", "请先选中一个 PDF 条目或其父条目。");
      return;
    }
    for (const item of items) {
      try {
        await runTranslation(item, null);
      } catch (error) {
        log("翻译选中条目失败", error);
      }
    }
  }

  const libraryActions = [
    { id: ITEM_MENU_ID, label: "翻译 MinerU Markdown 为中文", multi: true, run: translateSelectedItems },
    ...Object.entries(OPEN_LABELS).map(([target, label]) => ({
      id: ITEM_MENU_ID + "-" + target,
      label,
      multi: false,
      run: items => items.length === 1 && openMineru(items[0], target),
    })),
  ];

  // Zotero 在构建文献菜单时提供本次右键选中的 items，包括已经打开的窗口。
  function registerLibraryMenu() {
    if (state.libraryMenuID || !Zotero.MenuManager?.registerMenu) {
      return;
    }
    try {
      state.libraryMenuID = Zotero.MenuManager.registerMenu({
        menuID: ITEM_MENU_ID,
        pluginID: PLUGIN_ID,
        target: "main/library/item",
        menus: libraryActions.map(action => ({
          menuType: "menuitem",
          onShowing(_event, { menuElem, items, setVisible }) {
            menuElem.setAttribute("label", action.label);
            setVisible((action.multi || items.length === 1) && selectedItemsContainPDF(items));
          },
          onCommand(_event, { items }) {
            return action.run(items);
          },
        })),
      });
    } catch (error) {
      log("注册文献菜单失败，改用窗口菜单", error);
    }
  }

  function registerWindowMenus(window) {
    const document = window.document;
    // 旧版 Zotero 没有 MenuManager，保留窗口级挂载。
    const itemMenu = !state.libraryMenuID && document.querySelector("#zotero-itemmenu");
    if (itemMenu && !document.getElementById(ITEM_MENU_ID)) {
      const entries = libraryActions.map(action => {
        const entry = document.createXULElement("menuitem");
        entry.id = action.id;
        entry.setAttribute("label", action.label);
        entry.addEventListener("command", () => action.run(window.ZoteroPane?.getSelectedItems() || []));
        itemMenu.appendChild(entry);
        return entry;
      });
      const onPopupShowing = () => {
        const items = window.ZoteroPane?.getSelectedItems() || [];
        const hasPDF = selectedItemsContainPDF(items);
        entries.forEach((entry, i) => {
          entry.hidden = !hasPDF || (!libraryActions[i].multi && items.length !== 1);
        });
      };
      itemMenu.addEventListener("popupshowing", onPopupShowing);
      state.windows.get(window)?.cleanup.push(() => {
        itemMenu.removeEventListener("popupshowing", onPopupShowing);
        for (const entry of entries) {
          entry.remove();
        }
      });
    }

    const toolsPopup = document.querySelector("#menu_ToolsPopup");
    if (toolsPopup && !document.getElementById(TOOLS_MENU_ID)) {
      const menuItem = document.createXULElement("menuitem");
      menuItem.id = TOOLS_MENU_ID;
      menuItem.setAttribute("label", "翻译选中条目的 MinerU Markdown");
      menuItem.addEventListener("command", () => translateSelectedItems(window.ZoteroPane?.getSelectedItems() || []));
      toolsPopup.appendChild(menuItem);
      state.windows.get(window)?.cleanup.push(() => menuItem.remove());
    }
  }

  // 注册阅读器工具栏渲染回调：阅读器（含新开的标签页）每次挂载工具栏
  // 都会派发 renderToolbar，这里把按钮插进工具栏右侧的 .custom-sections
  function registerReaderToolbarButton() {
    if (!Zotero.Reader || typeof Zotero.Reader.registerEventListener !== "function") {
      log("Zotero.Reader.registerEventListener 不可用，无法注册工具栏按钮");
      return;
    }
    Zotero.Reader.registerEventListener("renderToolbar", onRenderToolbar, PLUGIN_ID);
    // 插件启动时可能已有打开的阅读器（它们的 renderToolbar 已经派发过了）
    for (const reader of getReaderInstances()) {
      waitAndInject(reader, 5000);
    }
  }

  // ---------------------------------------------------------------------------
  // 「编辑 → 设置」偏好面板
  // ---------------------------------------------------------------------------

  const PANE_ID = "llm-for-zotero-translator-prefpane";
  const PANE_SRC = "chrome://llm-for-zotero-translator/content/preferences.xhtml";
  const PANE_ICON = "chrome://llm-for-zotero-translator/content/icons/icon.png";
  const PANE_HELP_URL = "https://github.com/Vithrive/llm-for-zotero-translator";
  const MODEL_REFRESH_TIMEOUT = 20000;

  // 面板里的控件 id（test-preferences.js 也依赖这份映射）
  const PANE_FIELD = {
    provider: "lft-provider",
    providerHint: "lft-provider-hint",
    baseUrl: "lft-api-base",
    model: "lft-model",
    modelList: "lft-model-list",
    refreshModels: "lft-refresh-models",
    modelStatus: "lft-model-status",
    apiKey: "lft-api-key",
    apiKeyHint: "lft-api-key-hint",
    mineruRoot: "lft-mineru-root",
    overwrite: "lft-overwrite",
    skipReferences: "lft-skip-references",
  };

  function registerPrefsPane() {
    const panes = Zotero.PreferencePanes;
    if (!panes || typeof panes.register !== "function") {
      log("Zotero.PreferencePanes 不可用，跳过设置面板注册");
      return Promise.resolve();
    }
    return Promise.resolve(
      panes.register({
        pluginID: PLUGIN_ID,
        id: PANE_ID,
        src: PANE_SRC,
        label: PLUGIN_NAME,
        image: PANE_ICON,
        helpURL: PANE_HELP_URL,
      }),
    ).catch((error) => log("注册设置面板失败", error));
  }

  function setPref(name, value) {
    try {
      Zotero.Prefs.set(PREF_BRANCH + name, value, true);
    } catch (error) {
      log("写入偏好设置失败: " + name, error);
    }
  }

  function createHTMLElement(doc, tagName) {
    return doc.createElementNS("http://www.w3.org/1999/xhtml", tagName);
  }

  // 模型候选：写进 <datalist>，输入框仍是自由文本，可填列表外的任意模型名
  function setModelOptions(doc, datalist, models) {
    if (!datalist) {
      return;
    }
    datalist.replaceChildren();
    for (const model of models || []) {
      const option = createHTMLElement(doc, "option");
      option.setAttribute("value", model);
      option.textContent = model;
      datalist.appendChild(option);
    }
  }

  function setPaneStatus(element, text) {
    if (element) {
      element.textContent = text || "";
    }
  }

  function describeProvider(preset) {
    if (!preset.apiBase) {
      return "自定义：请填写 OpenAI 兼容接口基址，例如 http://localhost:8000/v1";
    }
    const keyNote = preset.requiresApiKey === false ? "，通常无需 API Key" : "";
    return "请求地址：" + preset.apiBase + "/chat/completions" + keyNote;
  }

  // 用服务商自己的 /models 接口拉取模型清单（拿不到就保留预设候选）
  async function refreshModelList({ doc, datalist, statusEl, baseUrl, apiKey }) {
    const base = String(baseUrl || "").trim().replace(/\/+$/, "");
    if (!base) {
      setPaneStatus(statusEl, "请先填写接口地址");
      return [];
    }
    setPaneStatus(statusEl, "正在获取模型列表…");
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller
      ? setTimeout(() => controller.abort(), MODEL_REFRESH_TIMEOUT)
      : null;
    try {
      const response = await fetch(base + "/models", {
        method: "GET",
        headers: buildRequestHeaders({ apiKey }),
        signal: controller ? controller.signal : undefined,
      });
      const text = await response.text();
      if (!response.ok) {
        throw new Error("HTTP " + response.status + " " + String(text).slice(0, 120));
      }
      let payload = null;
      try {
        payload = JSON.parse(text);
      } catch (_error) {
        throw new Error("响应不是合法 JSON");
      }
      const raw = Array.isArray(payload?.data)
        ? payload.data
        : Array.isArray(payload?.models)
          ? payload.models
          : [];
      const ids = raw
        .map((item) => (typeof item === "string" ? item : item?.id || item?.name || ""))
        .filter(Boolean)
        .sort();
      if (!ids.length) {
        throw new Error("响应里没有模型列表");
      }
      setModelOptions(doc, datalist, ids);
      setPaneStatus(statusEl, "已获取 " + ids.length + " 个模型（点输入框可选）");
      return ids;
    } catch (error) {
      setPaneStatus(statusEl, "获取失败：" + (error?.message || error));
      return [];
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  }

  function onPrefsLoad(prefWindow) {
    const doc = prefWindow && prefWindow.document;
    if (!doc) {
      return;
    }
    const get = (id) => doc.getElementById(id);
    const providerSelect = get(PANE_FIELD.provider);
    if (!providerSelect) {
      return;
    }
    const providerHint = get(PANE_FIELD.providerHint);
    const baseUrlInput = get(PANE_FIELD.baseUrl);
    const modelInput = get(PANE_FIELD.model);
    const modelList = get(PANE_FIELD.modelList);
    const refreshButton = get(PANE_FIELD.refreshModels);
    const modelStatus = get(PANE_FIELD.modelStatus);
    const apiKeyInput = get(PANE_FIELD.apiKey);
    const apiKeyHint = get(PANE_FIELD.apiKeyHint);
    const mineruRootInput = get(PANE_FIELD.mineruRoot);
    const overwriteCheckbox = get(PANE_FIELD.overwrite);
    const skipReferencesCheckbox = get(PANE_FIELD.skipReferences);

    const config = getConfig();

    // 服务商下拉：列表与 llm-for-zotero 的「AI 服务商」一致
    providerSelect.replaceChildren();
    for (const preset of PROVIDER_PRESETS) {
      const option = createHTMLElement(doc, "option");
      option.setAttribute("value", preset.id);
      option.textContent = preset.label;
      providerSelect.appendChild(option);
    }

    const renderProvider = (preset, writePrefs) => {
      if (baseUrlInput) {
        baseUrlInput.value = preset.apiBase || "";
      }
      setModelOptions(doc, modelList, preset.models || []);
      if (providerHint) {
        providerHint.textContent = describeProvider(preset);
      }
      if (apiKeyHint) {
        apiKeyHint.textContent =
          preset.requiresApiKey === false
            ? "该服务商通常不需要 API Key。"
            : "密钥存放在 Zotero 偏好设置 " + PREF_BRANCH + "apiKey 中（明文存储）。";
      }
      if (!writePrefs) {
        return;
      }
      setPref("provider", preset.id);
      setPref("baseUrl", preset.apiBase || "");
      const models = preset.models || [];
      if (models.length) {
        setPref("model", models[0]);
        if (modelInput) {
          modelInput.value = models[0];
        }
      }
    };

    // 初始值：偏好设置里的实测值优先，其次才是预设
    renderProvider(getProviderPreset(config.provider), false);
    providerSelect.value = config.provider;
    if (baseUrlInput) {
      baseUrlInput.value = config.baseUrl;
    }
    if (modelInput) {
      modelInput.value = config.model;
    }
    if (apiKeyInput) {
      apiKeyInput.value = config.apiKey;
    }
    if (mineruRootInput) {
      mineruRootInput.value = config.mineruRoot;
    }
    if (overwriteCheckbox) {
      overwriteCheckbox.checked = !!config.overwrite;
    }
    if (skipReferencesCheckbox) {
      skipReferencesCheckbox.checked = !!config.skipReferences;
    }

    providerSelect.addEventListener("change", () => {
      const preset = getProviderPreset(providerSelect.value);
      providerSelect.value = preset.id;
      renderProvider(preset, true);
      setPaneStatus(modelStatus, "");
    });
    baseUrlInput?.addEventListener("change", () =>
      setPref("baseUrl", String(baseUrlInput.value || "").trim()));
    modelInput?.addEventListener("change", () =>
      setPref("model", String(modelInput.value || "").trim()));
    apiKeyInput?.addEventListener("change", () =>
      setPref("apiKey", String(apiKeyInput.value || "").trim()));
    mineruRootInput?.addEventListener("change", () =>
      setPref("mineruRoot", String(mineruRootInput.value || "").trim()));
    overwriteCheckbox?.addEventListener("change", () =>
      setPref("overwrite", !!overwriteCheckbox.checked));
    skipReferencesCheckbox?.addEventListener("change", () =>
      setPref("skipReferences", !!skipReferencesCheckbox.checked));
    refreshButton?.addEventListener("click", () => {
      refreshModelList({
        doc,
        datalist: modelList,
        statusEl: modelStatus,
        baseUrl: baseUrlInput ? baseUrlInput.value : config.baseUrl,
        apiKey: apiKeyInput ? apiKeyInput.value : config.apiKey,
      });
    });
  }

  // ---------------------------------------------------------------------------
  // 生命周期
  // ---------------------------------------------------------------------------

  async function onStartup() {
    await Promise.all([
      Zotero.initializationPromise,
      Zotero.unlockPromise,
      Zotero.uiReadyPromise,
    ]);
    registerPrefsPane();
    migrateLegacyApiBases();
    registerReaderToolbarButton();
    registerLibraryMenu();
    // 安装、升级或重新启用插件时，现有主窗口不会再收到 onMainWindowLoad。
    for (const window of Zotero.getMainWindows?.() || []) {
      await onMainWindowLoad(window);
    }
    if (!state.intervalID) {
      state.intervalID = setInterval(() => {
        scanReaders();
      }, 1500);
    }
    scanReaders();
  }

  async function onMainWindowLoad(window) {
    if (!state.windows.has(window)) {
      state.windows.set(window, { cleanup: [] });
    }
    registerWindowMenus(window);
    window.setTimeout(() => {
      scanReaders();
    }, 1200);
  }

  function onMainWindowUnload(window) {
    const data = state.windows.get(window);
    if (!data) {
      return;
    }
    for (const fn of data.cleanup) {
      try {
        fn();
      } catch (error) {
        log("窗口清理失败", error);
      }
    }
    state.windows.delete(window);
  }

  function onShutdown() {
    if (state.libraryMenuID) {
      try {
        Zotero.MenuManager.unregisterMenu(state.libraryMenuID);
      } catch (error) {
        log("注销文献菜单失败", error);
      }
      state.libraryMenuID = null;
    }
    if (state.intervalID) {
      clearInterval(state.intervalID);
      state.intervalID = null;
    }
    try {
      Zotero.Reader?.unregisterEventListener?.("renderToolbar", onRenderToolbar);
    } catch (error) {
      log("注销 renderToolbar 监听失败", error);
    }
    for (const [window] of state.windows) {
      onMainWindowUnload(window);
    }
    state.windows.clear();
    for (const reader of getReaderInstances()) {
      const doc = getReaderDocument(reader);
      doc?.getElementById(READER_BUTTON_ID)?.parentNode?.remove();
      doc?.getElementById(READER_STYLE_ID)?.remove();
    }
  }

  return {
    hooks: {
      onStartup,
      onMainWindowLoad,
      onMainWindowUnload,
      onShutdown,
      onPrefsLoad,
    },
    // 仅供 tools/ 下的离线自检脚本使用，Zotero 运行时不依赖这些导出
    _internal: {
      PROVIDER_PRESETS,
      PANE_FIELD,
      getProviderPreset,
      resolveApiBase,
      getConfig,
      requestChatCompletion,
      refreshModelList,
      getLastRequestError: () => state.lastRequestError,
      getThinkingUnsupported: () => Array.from(state.thinkingUnsupported),
    },
  };
})();
