const TARGET_ATTRIBUTE = 'data-man-typer-target';
const EDITABLE_SELECTOR = [
  'input:is(:not([type]), [type="text"], [type="search"], [type="email"], [type="tel"], [type="url"], [type="number"], [type="password"])',
  'textarea',
  '[contenteditable="true"]',
  '[contenteditable=""]',
  '[contenteditable="plaintext-only"]',
].join(', ');

document.addEventListener('focusin', (event) => {
  const target = event.target instanceof Element ? event.target.closest(EDITABLE_SELECTOR) : null;
  if (!target) return;
  document.querySelector(`[${TARGET_ATTRIBUTE}]`)?.removeAttribute(TARGET_ATTRIBUTE);
  target.setAttribute(TARGET_ATTRIBUTE, '');
}, true);
