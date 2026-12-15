export function z5PickerHtml(script: string) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Import a Z5 story</title>
  <style>
    :root { color-scheme: light dark; }
    body { margin: 0; color: var(--color-text-primary, CanvasText); font: 0.94rem/1.55 system-ui, sans-serif; }
    main { padding: 1rem; max-inline-size: 42rem; }
    h1 { font-size: 1.15rem; margin: 0 0 0.65rem; }
    fieldset { padding: 0; margin: 0 0 0.85rem; min-inline-size: 0; border: 0; }
    legend, label[for=story] { font-weight: 600; }
    input[type=file] { display: block; max-inline-size: 100%; margin-block: 0.25rem 0.75rem; }
    legend { padding: 0; }
    .modes { display: flex; gap: 0.85rem; flex-wrap: wrap; }
    p { margin-block: 0.5rem 0.75rem; }
    pre { white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; }
    .actions { display: flex; align-items: center; flex-wrap: wrap; gap: 0.5rem; }
    button { font: inherit; padding: 0.35rem 0.8rem; border-radius: 0.5rem; border: 1px solid GrayText; cursor: pointer; }
    button[type=submit] { background: ButtonText; color: ButtonFace; }
    button:disabled { opacity: 0.55; cursor: default; }
    :focus-visible { outline: 2px solid Highlight; outline-offset: 3px; }
    [hidden] { display: none !important; }
  </style>
</head>
<body>
  <main>
    <h1>Import a Z5 story</h1>
    <form id="picker">
      <fieldset id="selection" disabled>
        <label for="story">Choose a story file</label>
        <input type="file" id="story" accept=".z5" aria-describedby="limit" required>
        <p id="limit">One raw Z5 file, up to 256 KiB.</p>
        <fieldset class="modes">
          <legend>Open as</legend>
          <label><input type="radio" name="mode" value="original" checked> Play Original</label>
          <label><input type="radio" name="mode" value="edit"> Edit</label>
        </fieldset>
      </fieldset>
      <p id="consent">Your AI client will relay the file to your private Z-machine engine when you choose Upload &amp; open. The picker does not add the file to your chat or File Library.</p>
      <div class="actions">
        <button type="submit" id="upload" aria-describedby="consent" disabled>Upload &amp; open</button>
        <button type="button" id="cancel" hidden>Cancel upload</button>
        <button type="button" id="check" hidden>Check upload status</button>
        <button type="button" id="continue" hidden>Continue in chat</button>
        <button type="button" id="fallback" hidden>Open browser picker</button>
      </div>
    </form>
    <p id="status" role="status" aria-live="polite">Connecting to the private engine…</p>
    <pre id="opening" aria-label="Story opening" hidden></pre>
  </main>
  <script type="module">${script.replace(/<\/script/giu, "<\\/script")}</script>
</body>
</html>`;
}
