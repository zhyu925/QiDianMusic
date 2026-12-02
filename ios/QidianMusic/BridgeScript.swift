import Foundation

/// 页面启动前注入的原生桥。
///
/// 安卓那边是 addJavascriptInterface 直接给同步对象；WKWebView 只有 postMessage，
/// 所以这里在 JS 侧造一层同名对象，保持 api.js / player.js / app.js 完全不用改：
///   window.QidianNet.request(id, json)
///   window.QidianNative.download(...) → 返回 taskId
///   window.QidianNative.taskStatus(id) → 同步返回状态 JSON
///   window.QidianNative.liveUpdate / liveStop / deleteDownload
enum BridgeScript {

    static let source = """
    (function () {
      var handlers = window.webkit && window.webkit.messageHandlers;
      if (!handlers) return;

      var statusCache = {};

      window.QidianNet = {
        request: function (id, json) {
          try { handlers.net.postMessage({ id: id, opts: json }); } catch (e) { /* 桥未就绪 */ }
        }
      };

      window.QidianNative = {
        download: function (url, source, filename, ext, recJson, folder) {
          var id = 't' + Date.now() + Math.floor(Math.random() * 1000);
          statusCache[id] = '{"status":"running"}';
          try {
            handlers.native.postMessage({
              cmd: 'download',
              taskId: id,
              url: String(url || ''),
              source: String(source || ''),
              filename: String(filename || ''),
              ext: String(ext || 'mp3'),
              rec: String(recJson || '{}'),
              folder: String(folder || '')
            });
          } catch (e) { /* 忽略 */ }
          return id;
        },
        taskStatus: function (id) {
          return statusCache[id] || '{"status":"unknown"}';
        },
        liveUpdate: function (json) {
          try { handlers.native.postMessage({ cmd: 'live', json: String(json || '{}') }); } catch (e) { /* 忽略 */ }
        },
        liveStop: function () {
          try { handlers.native.postMessage({ cmd: 'stop' }); } catch (e) { /* 忽略 */ }
        },
        deleteDownload: function (uri) {
          try { handlers.native.postMessage({ cmd: 'delete', uri: String(uri || '') }); } catch (e) { /* 忽略 */ }
        },
        setAppearance: function (mode) {
          try { handlers.native.postMessage({ cmd: 'appearance', mode: String(mode || '') }); } catch (e) { /* 忽略 */ }
        }
      };

      window.__qdNativeStatus = function (id, json) { statusCache[id] = json; };
    })();
    """
}
