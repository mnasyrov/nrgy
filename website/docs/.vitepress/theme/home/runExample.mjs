import frameHtml from './runner.html?raw';

// A separate origin prevents access to the page and its storage. A fresh worker
// keeps synchronous loops off the UI thread and drops all state between runs.
export function runExample(core, code, onResult) {
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.hidden = true;
  frame.title = 'Nrgy.js';
  const channel = new MessageChannel();
  const timer = setTimeout(() => finish({ timeout: true }), 2500);
  function cancel() {
    clearTimeout(timer);
    channel.port1.postMessage('stop');
    channel.port1.close();
    frame.remove();
  }
  function finish(result) {
    cancel();
    onResult(result);
  }
  channel.port1.onmessage = ({ data }) => {
    if (
      Array.isArray(data?.lines) &&
      data.lines.every((s) => typeof s === 'string')
    ) {
      finish({ lines: data.lines.slice(0, 30) });
    } else {
      finish({
        error: typeof data?.error === 'string' ? data.error : 'Invalid output',
      });
    }
  };
  frame.onload = () => {
    frame.contentWindow.postMessage({ core, code }, '*', [channel.port2]);
  };
  frame.srcdoc = frameHtml;
  document.body.appendChild(frame);
  return cancel;
}
