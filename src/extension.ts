import * as path from 'path';
import * as vscode from 'vscode';

class SvgPreviewEditorProvider implements vscode.CustomTextEditorProvider {
  public static readonly viewType = 'svgChanger.preview';

  private readonly panelsByUri = new Map<string, Set<vscode.WebviewPanel>>();

  public constructor(private readonly log: (message: string) => void) {}

  public hasOpenPanel(uri: vscode.Uri): boolean {
    const key = uri.toString();
    const set = this.panelsByUri.get(key);
    return Boolean(set && set.size > 0);
  }

  public refresh(uri: vscode.Uri, svgContent: string): void {
    const key = uri.toString();
    const panels = this.panelsByUri.get(key);
    if (!panels || panels.size === 0) {
      this.log(`Refresh skipped: preview panel not found for ${key}`);
      return;
    }

    const payload = {
      type: 'updateSvg',
      svgContent
    };

    for (const panel of panels) {
      void panel.webview.postMessage(payload);
    }

    this.log(`Preview updated (${panels.size} panel(s)) for ${key}`);
  }

  public async openPreviewBeside(uri: vscode.Uri): Promise<void> {
    this.log(`Open preview request for ${uri.toString()}`);
    await vscode.commands.executeCommand('vscode.openWith', uri, SvgPreviewEditorProvider.viewType, vscode.ViewColumn.Beside);
  }

  public async resolveCustomTextEditor(
    document: vscode.TextDocument,
    webviewPanel: vscode.WebviewPanel,
    _token: vscode.CancellationToken
  ): Promise<void> {
    webviewPanel.webview.options = {
      enableScripts: true
    };

    this.trackPanel(document.uri, webviewPanel);
    webviewPanel.webview.html = this.getHtml(webviewPanel.webview, document.getText());
    this.log(`Custom preview resolved for ${document.uri.toString()}`);
  }

  private trackPanel(uri: vscode.Uri, panel: vscode.WebviewPanel): void {
    const key = uri.toString();
    const set = this.panelsByUri.get(key) ?? new Set<vscode.WebviewPanel>();
    set.add(panel);
    this.panelsByUri.set(key, set);
    this.log(`Panel tracked for ${key}. Total panels: ${set.size}`);

    panel.onDidDispose(() => {
      const existing = this.panelsByUri.get(key);
      if (!existing) {
        return;
      }

      existing.delete(panel);
      if (existing.size === 0) {
        this.panelsByUri.delete(key);
        this.log(`All preview panels closed for ${key}`);
        return;
      }

      this.log(`Panel disposed for ${key}. Remaining panels: ${existing.size}`);
    });
  }

  private getHtml(_webview: vscode.Webview, svgContent: string): string {
    const nonce = getNonce();
    const initialSvgJson = JSON.stringify(svgContent);

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>SVG Preview</title>
  <style>
    :root {
      color-scheme: light dark;
    }

    html, body {
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      overflow: hidden;
      background: var(--vscode-editor-background);
      color: var(--vscode-editor-foreground);
      font-family: var(--vscode-font-family);
    }

    .wrap {
      width: 100%;
      height: 100%;
      display: flex;
      align-items: center;
      justify-content: center;
      box-sizing: border-box;
      padding: 12px;
      overflow: hidden;
      cursor: grab;
      position: relative;
    }

    .wrap.dragging {
      cursor: grabbing;
    }

    img {
      max-width: min(100%, 1800px);
      max-height: min(100%, 1800px);
      object-fit: contain;
      border: 1px solid var(--vscode-editorWidget-border, transparent);
      background:
        linear-gradient(45deg, rgba(127, 127, 127, 0.15) 25%, transparent 25%),
        linear-gradient(-45deg, rgba(127, 127, 127, 0.15) 25%, transparent 25%),
        linear-gradient(45deg, transparent 75%, rgba(127, 127, 127, 0.15) 75%),
        linear-gradient(-45deg, transparent 75%, rgba(127, 127, 127, 0.15) 75%);
      background-size: 20px 20px;
      background-position: 0 0, 0 10px, 10px -10px, -10px 0;
      transform-origin: center center;
      user-select: none;
      -webkit-user-drag: none;
    }

    .hint {
      position: absolute;
      right: 12px;
      bottom: 8px;
      opacity: 0.7;
      font-size: 12px;
      user-select: none;
      text-align: right;
      line-height: 1.35;
      background: color-mix(in srgb, var(--vscode-editor-background) 82%, transparent);
      padding: 6px 8px;
      border-radius: 8px;
      border: 1px solid var(--vscode-editorWidget-border, transparent);
    }

    .error {
      position: absolute;
      top: 8px;
      left: 12px;
      right: 12px;
      background: var(--vscode-inputValidation-errorBackground, rgba(120, 0, 0, 0.3));
      border: 1px solid var(--vscode-inputValidation-errorBorder, rgba(255, 0, 0, 0.5));
      color: var(--vscode-inputValidation-errorForeground, var(--vscode-editor-foreground));
      padding: 8px 10px;
      border-radius: 8px;
      font-size: 12px;
      display: none;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="error" id="errorBanner" role="status" aria-live="polite"></div>
    <img id="svgPreviewImage" alt="SVG preview" />
  </div>
  <div class="hint">Live preview при наборе • Колесо: zoom • Drag: панорама • Double click: reset</div>

  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const wrap = document.querySelector('.wrap');
    const image = document.getElementById('svgPreviewImage');
    const errorBanner = document.getElementById('errorBanner');

    let scale = 1;
    let tx = 0;
    let ty = 0;
    let isDragging = false;
    let dragStartX = 0;
    let dragStartY = 0;
    let hasError = false;

    function applyTransform() {
      image.style.transform = 'translate(' + tx + 'px, ' + ty + 'px) scale(' + scale + ')';
    }

    function resetTransform() {
      scale = 1;
      tx = 0;
      ty = 0;
      applyTransform();
    }

    function showError(message) {
      hasError = true;
      errorBanner.style.display = 'block';
      errorBanner.textContent = message;
    }

    function clearError() {
      hasError = false;
      errorBanner.style.display = 'none';
      errorBanner.textContent = '';
    }

    function validateSvg(svgText) {
      const parser = new DOMParser();
      const doc = parser.parseFromString(svgText, 'image/svg+xml');
      const parserError = doc.querySelector('parsererror');
      if (parserError) {
        const message = parserError.textContent?.trim() || 'SVG содержит синтаксическую ошибку';
        return { ok: false, message };
      }

      const svgRoot = doc.documentElement;
      if (!svgRoot || svgRoot.nodeName.toLowerCase() !== 'svg') {
        return { ok: false, message: 'Файл не содержит валидный корневой <svg> элемент' };
      }

      return { ok: true, message: '' };
    }

    function updateSvg(svgText) {
      const validation = validateSvg(svgText);
      if (!validation.ok) {
        showError(validation.message);
      } else {
        clearError();
      }

      const encodedSvg = encodeURIComponent(svgText);
      image.src = 'data:image/svg+xml;utf8,' + encodedSvg;
    }

    wrap.addEventListener('wheel', (event) => {
      event.preventDefault();
      const factor = event.deltaY < 0 ? 1.1 : 0.9;
      const nextScale = Math.min(20, Math.max(0.1, scale * factor));
      scale = nextScale;
      applyTransform();
    }, { passive: false });

    wrap.addEventListener('mousedown', (event) => {
      if (event.button !== 0) {
        return;
      }

      isDragging = true;
      dragStartX = event.clientX - tx;
      dragStartY = event.clientY - ty;
      wrap.classList.add('dragging');
    });

    window.addEventListener('mousemove', (event) => {
      if (!isDragging) {
        return;
      }

      tx = event.clientX - dragStartX;
      ty = event.clientY - dragStartY;
      applyTransform();
    });

    window.addEventListener('mouseup', () => {
      if (!isDragging) {
        return;
      }

      isDragging = false;
      wrap.classList.remove('dragging');
    });

    wrap.addEventListener('dblclick', () => {
      resetTransform();
    });

    window.addEventListener('message', (event) => {
      const message = event.data;
      if (!message || message.type !== 'updateSvg') {
        return;
      }

      updateSvg(message.svgContent || '');
    });

    updateSvg(${initialSvgJson});
    applyTransform();
  </script>
</body>
</html>`;
  }
}

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel('SVG Changer');
  context.subscriptions.push(output);

  const log = (message: string): void => {
    output.appendLine(`[SVG Changer] ${new Date().toLocaleTimeString()} ${message}`);
  };

  log('Extension activated');

  const provider = new SvgPreviewEditorProvider(log);
  const refreshDebounceByUri = new Map<string, NodeJS.Timeout>();
  const openingPreviewByUri = new Set<string>();
  const pendingOpenTimers = new Set<NodeJS.Timeout>();
  let autoPreviewEnabled = true;

  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusBar.name = 'SVG Changer';
  statusBar.command = 'svgChanger.openPreviewBeside';
  context.subscriptions.push(statusBar);

  const updateStatusBar = (editor?: vscode.TextEditor): void => {
    if (!editor || !isSvg(editor.document)) {
      statusBar.hide();
      return;
    }

    statusBar.text = autoPreviewEnabled ? '$(preview) SVG: Preview ON' : '$(circle-slash) SVG: Preview OFF';
    statusBar.tooltip = autoPreviewEnabled
      ? 'SVG Changer: открыть предпросмотр справа (автопревью включено)'
      : 'SVG Changer: открыть предпросмотр справа (автопревью выключено)';
    statusBar.show();
  };

  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(SvgPreviewEditorProvider.viewType, provider, {
      supportsMultipleEditorsPerDocument: true,
      webviewOptions: {
        retainContextWhenHidden: true
      }
    })
  );

  const maybeOpenPreview = async (
    document: vscode.TextDocument,
    fromColumn?: vscode.ViewColumn,
    options?: { force?: boolean; source?: string }
  ): Promise<void> => {
    if (!isSvg(document)) {
      return;
    }

    const source = options?.source ?? 'unknown';
    const key = document.uri.toString();

    if (!options?.force && !autoPreviewEnabled) {
      log(`Auto preview skipped for ${document.uri.toString()} (source=${source}, disabled)`);
      return;
    }

    if (provider.hasOpenPanel(document.uri)) {
      log(`Preview already opened for ${key} (source=${source})`);
      return;
    }

    if (openingPreviewByUri.has(key)) {
      log(`Preview opening already in progress for ${key} (source=${source})`);
      return;
    }

    openingPreviewByUri.add(key);

    try {
      await vscode.commands.executeCommand('vscode.openWith', document.uri, SvgPreviewEditorProvider.viewType, vscode.ViewColumn.Beside);
      log(`Preview opened for ${key} (source=${source})`);

      if (fromColumn !== undefined) {
        await vscode.window.showTextDocument(document, {
          viewColumn: fromColumn,
          preserveFocus: true,
          preview: false
        });
      }
    } catch (error) {
      log(`Failed to open preview for ${key} (source=${source}): ${String(error)}`);
      void vscode.window.showWarningMessage(`SVG preview was not opened: ${String(error)}`);
    } finally {
      openingPreviewByUri.delete(key);
    }
  };

  const ensurePreviewForVisibleEditors = (source: string): void => {
    for (const editor of vscode.window.visibleTextEditors) {
      if (!isSvg(editor.document)) {
        continue;
      }

      void maybeOpenPreview(editor.document, editor.viewColumn, { source });
    }
  };

  const ensurePreviewForUri = (uri: vscode.Uri, source: string): void => {
    const key = uri.toString();
    for (const editor of vscode.window.visibleTextEditors) {
      if (editor.document.uri.toString() !== key) {
        continue;
      }

      if (!isSvg(editor.document)) {
        return;
      }

      void maybeOpenPreview(editor.document, editor.viewColumn, { source });
      return;
    }
  };

  const resolveSvgDocument = async (target?: vscode.Uri): Promise<vscode.TextDocument | undefined> => {
    if (target) {
      const document = await vscode.workspace.openTextDocument(target);
      return isSvg(document) ? document : undefined;
    }

    const active = vscode.window.activeTextEditor?.document;
    if (!active) {
      return undefined;
    }

    return isSvg(active) ? active : undefined;
  };

  context.subscriptions.push(
    vscode.commands.registerCommand('svgChanger.openPreviewBeside', async (resource?: vscode.Uri) => {
      const document = await resolveSvgDocument(resource);
      if (!document) {
        log('openPreviewBeside: SVG document not found');
        void vscode.window.showInformationMessage('Откройте SVG файл (или выберите его в Explorer), чтобы запустить предпросмотр.');
        return;
      }

      const editor = await vscode.window.showTextDocument(document, {
        preserveFocus: true,
        preview: false
      });

      updateStatusBar(editor);
      await maybeOpenPreview(document, editor.viewColumn, { force: true, source: 'command' });
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('svgChanger.refreshPreview', async (resource?: vscode.Uri) => {
      const document = await resolveSvgDocument(resource);
      if (!document) {
        log('refreshPreview: SVG document not found');
        void vscode.window.showInformationMessage('Для обновления preview нужен открытый SVG файл.');
        return;
      }

      provider.refresh(document.uri, document.getText());
      if (!provider.hasOpenPanel(document.uri)) {
        const editor = await vscode.window.showTextDocument(document, {
          preserveFocus: true,
          preview: false
        });

        await maybeOpenPreview(document, editor.viewColumn, { force: true, source: 'refresh-command' });
      }

      log(`Manual refresh requested for ${document.uri.toString()}`);
      void vscode.window.setStatusBarMessage('SVG preview обновлён', 1200);
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('svgChanger.toggleAutoPreview', () => {
      autoPreviewEnabled = !autoPreviewEnabled;
      updateStatusBar(vscode.window.activeTextEditor);
      log(`Auto preview toggled: ${autoPreviewEnabled ? 'enabled' : 'disabled'}`);
      void vscode.window.showInformationMessage(
        autoPreviewEnabled ? 'SVG Changer: автопревью включено' : 'SVG Changer: автопревью выключено'
      );
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('svgChanger.showLogs', () => {
      output.show(true);
      log('Logs opened by command');
    })
  );

  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      if (!editor) {
        updateStatusBar(undefined);
        return;
      }

      updateStatusBar(editor);
      void maybeOpenPreview(editor.document, editor.viewColumn, { source: 'active-editor-changed' });
    })
  );

  context.subscriptions.push(
    vscode.workspace.onDidOpenTextDocument((document) => {
      if (!isSvg(document)) {
        return;
      }

      log(`SVG opened: ${document.uri.toString()}`);
      const active = vscode.window.activeTextEditor;
      if (active && active.document.uri.toString() === document.uri.toString()) {
        updateStatusBar(active);
        void maybeOpenPreview(document, active.viewColumn, { source: 'document-opened' });
      }

      ensurePreviewForVisibleEditors('document-opened-visible-fallback');

      const timer = setTimeout(() => {
        pendingOpenTimers.delete(timer);
        ensurePreviewForUri(document.uri, 'document-opened-delayed');
      }, 75);

      pendingOpenTimers.add(timer);
    })
  );

  context.subscriptions.push(
    vscode.window.onDidChangeVisibleTextEditors(() => {
      ensurePreviewForVisibleEditors('visible-editors-changed');
    })
  );

  context.subscriptions.push(
    vscode.workspace.onDidChangeTextDocument((event) => {
      const document = event.document;
      if (!isSvg(document)) {
        return;
      }

      const key = document.uri.toString();
      const existing = refreshDebounceByUri.get(key);
      if (existing) {
        clearTimeout(existing);
      }

      const handle = setTimeout(() => {
        log(`Live refresh for ${document.uri.toString()}`);
        provider.refresh(document.uri, document.getText());
        refreshDebounceByUri.delete(key);
      }, 160);

      refreshDebounceByUri.set(key, handle);
    })
  );

  context.subscriptions.push(
    vscode.workspace.onDidSaveTextDocument((document) => {
      if (!isSvg(document)) {
        return;
      }

      log(`Saved: ${document.uri.toString()}`);
      provider.refresh(document.uri, document.getText());
    })
  );

  context.subscriptions.push({
    dispose: () => {
      for (const handle of refreshDebounceByUri.values()) {
        clearTimeout(handle);
      }
      refreshDebounceByUri.clear();
      openingPreviewByUri.clear();

      for (const timer of pendingOpenTimers.values()) {
        clearTimeout(timer);
      }
      pendingOpenTimers.clear();
    }
  });

  if (vscode.window.activeTextEditor) {
    updateStatusBar(vscode.window.activeTextEditor);
    void maybeOpenPreview(vscode.window.activeTextEditor.document, vscode.window.activeTextEditor.viewColumn, {
      source: 'activate'
    });
  }

  ensurePreviewForVisibleEditors('activate-visible-fallback');
}

export function deactivate(): void {
  // no-op
}

function isSvg(document: vscode.TextDocument): boolean {
  if (document.isUntitled) {
    return document.languageId === 'svg';
  }

  return document.languageId === 'svg' || path.extname(document.uri.fsPath).toLowerCase() === '.svg';
}

function getNonce(): string {
  let text = '';
  const possible = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  for (let i = 0; i < 16; i += 1) {
    text += possible.charAt(Math.floor(Math.random() * possible.length));
  }
  return text;
}
