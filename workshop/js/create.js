// Mock adapter: the input never leaves this page.
export function initCreate({openTask}) {
  const el = id => document.getElementById('gen-' + id);
  const tabs = document.querySelectorAll('[data-gen-tab]');
  for (const tab of tabs) tab.onclick = () => {
    for (const other of tabs) {
      other.classList.toggle('is-active', other === tab);
      other.setAttribute('aria-selected', String(other === tab));
    }
    el('input').hidden = tab.dataset.genTab !== 'text';
    el('pick').hidden = !el('input').hidden;
  };
  el('pick-btn').onclick = () => el('file').click();
  el('file').onchange = () => {
    const file = el('file').files[0];
    const preview = el('preview');
    URL.revokeObjectURL(preview.src);
    preview.hidden = !file;
    el('fileinfo').textContent = file?.name || 'No image selected';
    if (file) preview.src = URL.createObjectURL(file);
  };
  el('height').required = true;
  el('submit').onclick = () => {
    if (el('height').reportValidity()) openTask('robot');
  };
  el('input').onkeydown = e => {
    if (e.key === 'Enter' && !e.isComposing) el('submit').click();
  };
  return {render() {}};
}
