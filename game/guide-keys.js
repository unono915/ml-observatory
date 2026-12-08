// Loaded before the kernel so that, while the guide is open, Esc closes the guide instead of pausing.
window.addEventListener('keydown', (event) => {
  const guide = document.getElementById('guide-dialog');
  if (event.key !== 'Escape' || !guide || guide.hidden) return;
  event.stopImmediatePropagation();
  event.preventDefault();
  document.getElementById('guide-close').click();
}, true);
