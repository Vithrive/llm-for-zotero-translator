// 离线验证「翻译 MinerU」按钮的挂载位置（不需要启动 Zotero）
// 运行：node tools/test-reader-button.js
//
// 用最小 DOM/Reader 桩复刻 Zotero 阅读器工具栏结构：
//   .toolbar > .end > .custom-sections > .section > button(...)
// 以及 Zotero.Reader.registerEventListener("renderToolbar", …) 的派发行为。
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SCRIPT = path.join(__dirname, '..', 'addon', 'chrome', 'content', 'scripts', 'llm-for-zotero-translator.js');
let failures = 0;
function check(name, cond, extra) {
  const ok = !!cond;
  if (!ok) failures++;
  console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (ok || extra === undefined ? '' : '  -> ' + extra));
}

// ---------------------------------------------------------------- 最小 DOM
class El {
  constructor(tag, doc) {
    this.tagName = String(tag).toUpperCase();
    this.ownerDocument = doc;
    this.children = [];
    this.parentNode = null;
    this.attributes = new Map();
    this.style = { setProperty() {} };
    this.textContent = '';
    this.listeners = new Map();
    this.className = '';
    this.classList = {
      add: (...cs) => {
        this.className = [this.className, ...cs].filter(Boolean).join(' ');
      },
      remove: (...cs) => {
        this.className = this.className
          .split(/\s+/)
          .filter((c) => c && !cs.includes(c))
          .join(' ');
      },
      contains: (c) => this.className.split(/\s+/).includes(c),
    };
  }
  get id() {
    return this.attributes.get('id') || '';
  }
  set id(v) {
    this.attributes.set('id', v);
  }
  setAttribute(k, v) {
    this.attributes.set(k, String(v));
  }
  getAttribute(k) {
    return this.attributes.get(k);
  }
  appendChild(node) {
    if (node.parentNode) node.parentNode.removeChild(node);
    node.parentNode = this;
    this.children.push(node);
    return node;
  }
  insertBefore(node, ref) {
    if (node.parentNode) node.parentNode.removeChild(node);
    node.parentNode = this;
    const i = ref ? this.children.indexOf(ref) : -1;
    if (i === -1) this.children.push(node);
    else this.children.splice(i, 0, node);
    return node;
  }
  removeChild(node) {
    const i = this.children.indexOf(node);
    if (i >= 0) this.children.splice(i, 1);
    node.parentNode = null;
    return node;
  }
  remove() {
    if (this.parentNode) this.parentNode.removeChild(this);
  }
  get firstChild() {
    return this.children[0] || null;
  }
  replaceChildren(...nodes) {
    for (const c of this.children.slice()) c.parentNode = null;
    this.children = [];
    for (const n of nodes) this.appendChild(n);
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  removeEventListener(type, fn) {
    const arr = this.listeners.get(type) || [];
    const i = arr.indexOf(fn);
    if (i >= 0) arr.splice(i, 1);
  }
  matches(sel) {
    return sel.startsWith('.') && this.classList.contains(sel.slice(1));
  }
  querySelector(sel) {
    return this.querySelectorAll(sel)[0] || null;
  }
  querySelectorAll(sel) {
    // 只支持 ".a .b" 形式的 class 后代选择器
    const parts = String(sel).trim().split(/\s+/).map((p) => p.replace(/^\./, ''));
    const out = [];
    const visit = (node, idx) => {
      for (const child of node.children) {
        if (child.classList.contains(parts[idx])) {
          if (idx === parts.length - 1) out.push(child);
          else visit(child, idx + 1);
        } else {
          visit(child, idx);
        }
      }
    };
    visit(this, 0);
    return out;
  }
}

function makeReaderDocument(withToolbar) {
  const doc = new El('#document', null);
  doc.ownerDocument = doc;
  const head = new El('head', doc);
  const body = new El('body', doc);
  doc.appendChild(head);
  doc.appendChild(body);
  doc.head = head;
  doc.body = body;
  doc.createElement = (tag) => new El(tag, doc);
  doc.createElementNS = (_, tag) => doc.createElement(tag);
  doc.createXULElement = doc.createElement;
  doc.getElementById = (id) => {
    let found = null;
    const visit = (n) => {
      if (found) return;
      if (n.attributes.get('id') === id) found = n;
      for (const c of n.children) visit(c);
    };
    visit(doc);
    return found;
  };
  if (withToolbar) {
    const toolbar = new El('div', doc);
    toolbar.className = 'toolbar';
    const end = new El('div', doc);
    end.className = 'end';
    const sections = new El('div', doc);
    sections.className = 'custom-sections';
    end.appendChild(sections);
    const appearance = new El('button', doc);
    appearance.className = 'toolbar-button';
    appearance.id = 'appearance';
    end.appendChild(appearance);
    toolbar.appendChild(end);
    body.appendChild(toolbar);
    doc.builtinToolbarNodes = { toolbar, end, sections, appearance };
  }
  return doc;
}

// ---------------------------------------------------------------- Zotero 桩
function makeContext(readerDoc, reader) {
  const listeners = [];
  const registeredPanes = [];
  const customSections = readerDoc && readerDoc.querySelectorAll('.toolbar .end .custom-sections')[0];
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    Components: { classes: {}, interfaces: {} },
    Zotero: {
      debug: () => {},
      initializationPromise: Promise.resolve(),
      unlockPromise: Promise.resolve(),
      uiReadyPromise: Promise.resolve(),
      Prefs: { get: () => undefined },
      ProgressWindow: function () {
        this.changeHeadline = () => {};
        this.addDescription = () => {};
        this.show = () => {};
        this.startCloseTimer = () => {};
      },
      alert: () => {},
      File: { getContentsAsync: async () => '', putContentsAsync: async () => {} },
      Items: { getAsync: async () => [] },
      Reader: {
        _readers: [reader],
        registerEventListener(type, handler, pluginID) {
          listeners.push({ type, handler, pluginID });
        },
        unregisterEventListener(type, handler) {
          const i = listeners.findIndex((l) => l.type === type && l.handler === handler);
          if (i >= 0) listeners.splice(i, 1);
        },
      },
      PreferencePanes: {
        register(options) {
          registeredPanes.push(options);
          return Promise.resolve(options.id);
        },
      },
    },
  };
  sandbox.globalThis = sandbox;
  const dispatchers = {
    fireRenderToolbar() {
      // 复刻 Zotero CustomSections：把 append 收到的节点塞进 .custom-sections
      const append = (...nodes) => {
        for (const n of nodes) customSections.appendChild(n);
      };
      for (const l of listeners.filter((l) => l.type === 'renderToolbar')) {
        l.handler({ reader, doc: readerDoc, params: {}, append });
      }
    },
    // 模拟 React 重新挂载工具栏：清空 .custom-sections 后再派发一次事件
    remountToolbar() {
      customSections.replaceChildren();
      dispatchers.fireRenderToolbar();
    },
    listeners,
  };
  return { sandbox, dispatchers, registeredPanes };
}

function loadPlugin(sandbox) {
  const code = fs.readFileSync(SCRIPT, 'utf8');
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: path.basename(SCRIPT) });
  return sandbox.LlmForZoteroTranslator;
}

// ---------------------------------------------------------------- 用例
(async () => {
  // 用例 1：renderToolbar 事件 -> 按钮落在官方右侧容器里
  {
    const readerDoc = makeReaderDocument(true);
    const reader = { _iframeWindow: { document: readerDoc } };
    const { sandbox, dispatchers, registeredPanes } = makeContext(readerDoc, reader);
    const plugin = loadPlugin(sandbox);
    await plugin.hooks.onStartup();

    check('注册了「编辑 → 设置」面板',
      registeredPanes.length === 1 &&
      registeredPanes[0].pluginID === 'llm-for-zotero-translator@cszr' &&
      /preferences\.xhtml$/.test(String(registeredPanes[0].src)),
      JSON.stringify(registeredPanes.map((p) => [p.pluginID, p.src])));

    check('注册了 renderToolbar 监听（pluginID 正确）',
      dispatchers.listeners.length === 1 &&
      dispatchers.listeners[0].type === 'renderToolbar' &&
      dispatchers.listeners[0].pluginID === 'llm-for-zotero-translator@cszr',
      JSON.stringify(dispatchers.listeners.map((l) => [l.type, l.pluginID])));

    dispatchers.fireRenderToolbar();
    const btn = readerDoc.getElementById('llm-for-zotero-translator-reader-button');
    check('renderToolbar 后按钮已挂载', !!btn);
    const sections = readerDoc.builtinToolbarNodes.sections;
    check('按钮位于 .toolbar .end .custom-sections > .section 内',
      !!btn && btn.parentNode && btn.parentNode.classList.contains('section') &&
      btn.parentNode.parentNode === sections,
      btn && btn.parentNode && btn.parentNode.className);
    check('按钮在工具栏右侧分组 .end 里（与 Zotero 自带按钮同组）',
      readerDoc.builtinToolbarNodes.end.querySelectorAll('.section').some((s) => s.children.includes(btn)));
    check('插在自带按钮之前，没有被挤到工具栏外', sections.children[0] === btn.parentNode);
    check('按钮文案正确', btn && btn.textContent === '翻译 MinerU', btn && btn.textContent);
    check('注入了阅读器样式，且不含任何 fixed/absolute 定位',
      !!readerDoc.getElementById('llm-for-zotero-translator-reader-style') &&
      !/position\s*:\s*(fixed|absolute)/.test(
        readerDoc.getElementById('llm-for-zotero-translator-reader-style').textContent));
    check('重复派发事件不会产生第二个按钮',
      (dispatchers.fireRenderToolbar(), readerDoc.querySelectorAll('.section').length === 1));
    check('按钮宽度受控（工具栏空间有限，带省略号）', (() => {
      const css = readerDoc.getElementById('llm-for-zotero-translator-reader-style').textContent;
      return /max-width:\s*150px/.test(css) && /text-overflow:\s*ellipsis/.test(css) &&
        /white-space:\s*nowrap/.test(css);
    })());

    // 关键回归：React 重新挂载工具栏会清空 .custom-sections，按钮必须自动补回来
    dispatchers.remountToolbar();
    const after = readerDoc.getElementById('llm-for-zotero-translator-reader-button');
    check('工具栏重新挂载后按钮自动补回（不会消失）',
      !!after && !!after.parentNode && after.parentNode.classList.contains('section') &&
      after.parentNode.parentNode === sections && sections.children.length === 1,
      after ? 'sections.children=' + sections.children.length : 'button missing');

    const clickHandlers = after.listeners.get('click') || [];
    check('按钮注册了点击回调', clickHandlers.length === 1, String(clickHandlers.length));
    for (const fn of clickHandlers) {
      await fn({ preventDefault() {}, stopPropagation() {} });
    }
    check('点击回调可执行', true);

    plugin.hooks.onShutdown();
    check('卸载后按钮与样式被清理',
      !readerDoc.getElementById('llm-for-zotero-translator-reader-button') &&
      !readerDoc.getElementById('llm-for-zotero-translator-folder-button') &&
      !readerDoc.getElementById('llm-for-zotero-translator-reader-style'));
    check('卸载后监听被注销', dispatchers.listeners.length === 0);
  }

  // 用例 2：轮询兜底——工具栏已渲染但事件错过时也能挂上
  {
    const readerDoc = makeReaderDocument(true);
    const reader = { _iframeWindow: { document: readerDoc } };
    const { sandbox } = makeContext(readerDoc, reader);
    const plugin = loadPlugin(sandbox);
    await plugin.hooks.onStartup();
    const btn = readerDoc.getElementById('llm-for-zotero-translator-reader-button');
    check('轮询兜底：按钮挂进 .custom-sections > .section',
      !!btn && !!btn.parentNode && btn.parentNode.classList.contains('section') &&
      btn.parentNode.parentNode === readerDoc.builtinToolbarNodes.sections);
    plugin.hooks.onShutdown();
  }

  // 用例 3：工具栏还没渲染时绝不乱挂（旧版会退回 body + position:fixed）
  {
    const readerDoc = makeReaderDocument(false);
    const reader = { _iframeWindow: { document: readerDoc } };
    const { sandbox } = makeContext(readerDoc, reader);
    const plugin = loadPlugin(sandbox);
    await plugin.hooks.onStartup();
    check('找不到官方容器时不挂到 body（避免位置偏移）',
      !readerDoc.getElementById('llm-for-zotero-translator-reader-button') &&
      readerDoc.body.children.every((c) => !(c.id === 'llm-for-zotero-translator-reader-button')));
    plugin.hooks.onShutdown();
  }

  // 用例 4：生命周期钩子完整
  {
    const readerDoc = makeReaderDocument(true);
    const reader = { _iframeWindow: { document: readerDoc } };
    const { sandbox } = makeContext(readerDoc, reader);
    const plugin = loadPlugin(sandbox);
    check('暴露的生命周期钩子完整',
      ['onStartup', 'onMainWindowLoad', 'onMainWindowUnload', 'onShutdown'].every((k) => typeof plugin.hooks[k] === 'function'));
  }

  // 用例 5：从阅读器和文献右键打开链接附件的 MinerU 文件，不访问 PDF 路径。
  {
    const doc = makeReaderDocument(true);
    const reader = { type: 'pdf', itemID: 42, _iframeWindow: { document: doc } };
    const { sandbox, dispatchers } = makeContext(doc, reader);
    const z = sandbox.Zotero;
    const root = 'X:\\外部盘\\MinerU 结果';
    const dir = root + '\\42';
    const source = dir + '\\full.md';
    const translation = dir + '\\A_ Study.zh.md';
    const old = dir + '\\old.zh.md';
    const files = new Map([[source, '# A: Study'], [translation, '译文']]);
    const dirs = new Set([dir]);
    const launched = [], notices = [], forbidden = [];
    const pdf = new Proxy({
      id: 42, isAttachment: () => true, isPDFAttachment: () => true,
    }, {
      get(obj, key) {
        if (!(key in obj) && key !== 'then') forbidden.push(key);
        return obj[key];
      },
      set(obj, key) { forbidden.push(key); return false; },
    });
    const second = { id: 43, isAttachment: () => true, attachmentContentType: 'application/pdf' };
    const other = { id: 44, isAttachment: () => true, attachmentFilename: 'notes.txt' };
    const parent = { isRegularItem: () => true, getAttachments: () => [42, 43, 44] };
    const items = new Map([[42, pdf], [43, second], [44, other]]);
    z.Items.get = ids => Array.isArray(ids) ? ids.map(id => items.get(id)) : items.get(ids);
    z.Items.getAsync = async ids => z.Items.get(ids);
    z.Prefs.get = name => name.endsWith('.mineruRoot') ? root + '\\' : undefined;
    z.File.pathToFile = p => ({
      exists: () => files.has(p) || dirs.has(p),
      isDirectory: () => dirs.has(p), isFile: () => files.has(p),
      fileSize: files.get(p)?.length,
    });
    z.File.iterateDirectory = async (folder, fn) => {
      for (const p of files.keys()) {
        if (path.win32.dirname(p) === folder) fn({ path: p, name: path.win32.basename(p), isDir: false });
      }
    };
    z.File.getContentsAsync = async p => files.get(p);
    z.File.putContentsAsync = async p => forbidden.push(p);
    z.launchFile = p => launched.push(p);
    z.ProgressWindow = function () { throw new Error('use alert'); };
    z.alert = (_, title, message) => notices.push(message);
    const main = makeReaderDocument(false);
    const menu = main.createXULElement('menupopup');
    const tools = main.createXULElement('menupopup');
    main.body.appendChild(menu);
    main.body.appendChild(tools);
    main.querySelector = selector => selector === '#zotero-itemmenu' ? menu : tools;
    let selected = [pdf];
    const win = { document: main, setTimeout() {}, ZoteroPane: { getSelectedItems: () => selected } };
    z.getMainWindows = () => [win];
    const plugin = loadPlugin(sandbox);
    await plugin.hooks.onStartup();
    check('旧版 Zotero 在现有窗口启用插件时直接挂载右键菜单', menu.children.length === 4);
    await plugin.hooks.onMainWindowLoad(win);
    dispatchers.remountToolbar();
    const folder = doc.getElementById('llm-for-zotero-translator-folder-button');
    check('重挂后翻译按钮旁有可访问的文件夹按钮',
      folder?.getAttribute('aria-label') === '打开 MinerU 文件夹' && folder.parentNode.children[1] === folder);
    await folder.listeners.get('click')[0]({ preventDefault() {}, stopPropagation() {} });
    check('未配置 API Key 时可按阅读器附件 ID 打开自定义目录', launched.pop() === dir);
    const translate = doc.getElementById('llm-for-zotero-translator-reader-button');
    for (const [label, button, results] of [['翻译', translate, notices], ['文件夹', folder, launched]]) {
      // 使用缺少 API Key 的提示来计数翻译入口，不发出真实请求。
      const emit = async (type, timeStamp, props = {}) => {
        const event = {
          pointerType: 'mouse', pointerId: 1, button: 0, detail: 0, timeStamp,
          preventDefault() { this.defaultPrevented = true; },
          stopPropagation() { this.stopped = true; },
          ...props,
        };
        for (const fn of button.listeners.get(type) || []) await fn(event);
        return event;
      };
      const css = doc.getElementById('llm-for-zotero-translator-reader-style').textContent;
      check(label + '：与阅读器原生按钮一样排除窗口拖动',
        button.classList.contains('toolbar-button') &&
        css.split('}').some(rule => rule.includes('#' + button.id) && rule.includes('-moz-window-dragging: no-drag')));
      await emit('pointerdown', 100);
      await emit('pointerup', 150);
      check(label + '：按下和松开不会提前触发或重复执行', !results.length);
      await emit('click', 151, { detail: 1 });
      check(label + '：第一个原生 click 立即执行一次',
        results.length === 1 && (button === folder ? results[0] === dir : results[0].includes('API Key')));
      await emit('pointerdown', 220);
      await emit('pointerup', 260);
      await emit('click', 261, { detail: 2 });
      check(label + '：忽略双击中的第二次 click', results.length === 1);
      await emit('pointerdown', 900);
      await emit('pointerup', 950);
      await emit('click', 951, { detail: 1 });
      check(label + '：下一次独立单击正常执行', results.length === 2);
      await emit('pointerdown', 1800, { button: 2 });
      await emit('pointerup', 1850, { button: 2 });
      await emit('pointerdown', 2000);
      await emit('pointerleave', 2010);
      await emit('pointerup', 2050);
      await emit('pointerdown', 2200);
      await emit('pointercancel', 2210);
      await emit('pointerup', 2250);
      check(label + '：右键、拖离和取消操作不触发', results.length === 2);
      await emit('click', 2500, { pointerType: '', detail: 0 });
      await emit('pointerdown', 3000, { pointerType: 'touch' });
      await emit('pointerup', 3050, { pointerType: 'touch' });
      await emit('click', 3051, { pointerType: 'touch', detail: 1 });
      check(label + '：键盘和触摸操作各执行一次', results.length === 4);
      button.disabled = true;
      await emit('pointerdown', 3700);
      await emit('pointerup', 3750);
      await emit('click', 3751, { detail: 1 });
      check(label + '：禁用时不执行', results.length === 4);
      button.disabled = false;
      results.length = 0;
    }
    const popup = () => menu.listeners.get('popupshowing')[0]();
    const command = target => main.getElementById('llm-for-zotero-translator-item-menu-' + target)
      .listeners.get('command')[0]();
    popup();
    check('单选 PDF 显示三项打开命令，重复加载不增加菜单',
      menu.children.length === 4 && menu.children.every(e => !e.hidden));
    await command('source');
    check('打开 full.md', launched.pop() === source);
    await command('translation');
    check('打开中文译文', launched.pop() === translation);
    selected = [parent];
    popup();
    await command('folder');
    check('父条目定位到唯一已有目录的 PDF', launched.pop() === dir);
    dirs.add(root + '\\43');
    await command('source');
    check('多份 PDF 有缓存时提示选择具体附件', !launched.length && notices.pop().includes('多个'));
    selected = [pdf, second];
    popup();
    check('多选时只保留原批量翻译功能', !menu.children[0].hidden && menu.children.slice(1).every(e => e.hidden));
    selected = [other];
    popup();
    check('非 PDF 隐藏菜单', menu.children.every(e => e.hidden));
    selected = [pdf];
    popup();
    files.set(old, '旧译文');
    await command('translation');
    check('多份译文按原文标题及文件名清理规则匹配', launched.pop() === translation);
    files.delete(source);
    await command('translation');
    check('多份译文无法区分时只打开目录', launched.pop() === dir && notices.pop().includes('选择'));
    await command('source');
    check('原文缺失提示具体路径', !launched.length && notices.pop().includes(source));
    files.delete(translation);
    await command('translation');
    check('只剩一份旧译文仍可打开', launched.pop() === old);
    files.set(old, '');
    await command('translation');
    check('避免打开翻译中的空文件', !launched.length && notices.pop().includes('为空'));
    files.clear();
    await command('translation');
    check('缺少译文时给出提示', !launched.length && notices.pop().includes('尚未找到译文'));
    dirs.clear();
    await command('folder');
    check('缺少缓存时提示预期目录', !launched.length && notices.pop().includes(dir));
    check('未读写 PDF 路径、保存附件或写入文件', !forbidden.length, String(forbidden));
    plugin.hooks.onShutdown();
    check('卸载后清理所有插件菜单及事件',
      !menu.children.length && !tools.children.length && !menu.listeners.get('popupshowing').length);

    // Zotero 10 在主窗口已经打开时升级插件，只触发 startup。
    let registered = null;
    z.MenuManager = {
      registerMenu(options) { registered = options; return 'registered-menu-key'; },
      unregisterMenu(key) { if (key === 'registered-menu-key') registered = null; },
    };
    await plugin.hooks.onStartup();
    check('无需等待窗口加载，启动时即向 MenuManager 注册文献右键菜单',
      registered?.target === 'main/library/item' && registered.pluginID === 'llm-for-zotero-translator@cszr' &&
      registered.menus.length === 4 && !menu.children.length);
    const renderNative = items => registered.menus.map(action => {
      const menuElem = main.createXULElement('menuitem');
      const context = { items, menuElem, setVisible(visible) { menuElem.hidden = !visible; } };
      action.onShowing({}, context);
      return { label: menuElem.getAttribute('label'), hidden: menuElem.hidden, run: () => action.onCommand({}, context) };
    }).filter(entry => !entry.hidden);
    selected = [other];
    dirs.add(dir);
    files.set(source, '# A: Study');
    files.set(translation, '译文');
    for (const [name, item] of [['链接 PDF', pdf], ['父文献', parent]]) {
      const commands = renderNative([item]).slice(1);
      check(name + ' 显示三个打开命令', commands.map(c => c.label).join('|') ===
        '打开 MinerU 文件夹|打开 MinerU 原文|打开 MinerU 译文');
      for (const cmd of commands) await cmd.run();
      check(name + ' 用右键上下文定位三项目标，不依赖活动窗口选区',
        launched.splice(0).join('|') === [dir, source, translation].join('|') && !forbidden.length);
    }
    check('原生菜单按当前右键选择更新可见性',
      renderNative([pdf, second]).length === 1 && !renderNative([other]).length);
    await plugin.hooks.onMainWindowLoad(win);
    check('收到新窗口事件时不会重复添加传统菜单', !menu.children.length && tools.children.length === 1);
    plugin.hooks.onShutdown();
    check('关闭插件时用注册返回的键移除原生菜单', !registered);
  }

  console.log(failures === 0 ? '\nALL PASS' : '\n' + failures + ' FAILURE(S)');
  process.exit(failures === 0 ? 0 : 1);
})();
