import '@fontsource-variable/fredoka';
import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
import './style.css';

for (const button of document.querySelectorAll<HTMLButtonElement>('button[data-copy]')) {
  const label = button.querySelector('span')!;
  const [copyIcon, checkIcon] = button.querySelectorAll('svg');
  let timer: number | undefined;
  button.addEventListener('click', () => {
    navigator.clipboard?.writeText(button.dataset.copy!).catch(() => {});
    label.textContent = 'Copied';
    copyIcon!.classList.add('hidden');
    checkIcon!.classList.remove('hidden');
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      label.textContent = 'Copy';
      copyIcon!.classList.remove('hidden');
      checkIcon!.classList.add('hidden');
    }, 1400);
  });
}

// The demo only takes the pointer once asked: until then, dragging over it scrolls the page.
const demo = document.getElementById('demo')!;
document.getElementById('demo-play')!.addEventListener('click', (event) => {
  demo.classList.remove('pointer-events-none');
  (event.currentTarget as HTMLElement).remove();
});
