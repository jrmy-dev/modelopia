import '@fontsource-variable/fredoka';
import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
import './style.css';

const status = Object.assign(document.createElement('span'), { className: 'sr-only' });
status.setAttribute('aria-live', 'polite');
document.body.append(status);

for (const button of document.querySelectorAll<HTMLButtonElement>('button[data-copy]')) {
  const label = button.querySelector('span')!;
  const [copyIcon, checkIcon] = button.querySelectorAll('svg');
  let timer: number | undefined;
  const show = (copied: boolean) => {
    label.textContent = copied ? 'Copied' : 'Copy failed';
    // The button's fixed aria-label hides its text, so screen readers hear the outcome here.
    status.textContent = copied ? 'Copied to the clipboard' : 'Copy failed';
    copyIcon!.classList.toggle('hidden', copied);
    checkIcon!.classList.toggle('hidden', !copied);
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      label.textContent = 'Copy';
      status.textContent = '';
      copyIcon!.classList.remove('hidden');
      checkIcon!.classList.add('hidden');
    }, 1400);
  };
  button.addEventListener('click', () => {
    // Without a secure context there is no clipboard API at all.
    if (!navigator.clipboard) return show(false);
    navigator.clipboard.writeText(button.dataset.copy!).then(
      () => show(true),
      () => show(false),
    );
  });
}

if (!matchMedia('(prefers-reduced-motion: reduce)').matches && 'IntersectionObserver' in window) {
  document.documentElement.classList.add('motion');
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add('shown');
        observer.unobserve(entry.target);
      }
    },
    { rootMargin: '0px 0px -10% 0px' },
  );
  for (const node of document.querySelectorAll<HTMLElement>('.reveal')) {
    // List items cascade in rather than landing all at once.
    if (node.tagName === 'LI') node.style.transitionDelay = `${[...node.parentElement!.children].indexOf(node) * 80}ms`;
    observer.observe(node);
  }
}

const toTop = document.getElementById('to-top')!;
const updateToTop = () => toTop.classList.toggle('visible', scrollY > innerHeight);
addEventListener('scroll', updateToTop, { passive: true });
updateToTop();

// The demo only takes the pointer once asked: until then, dragging over it scrolls the page.
const demo = document.getElementById('demo')!;
document.getElementById('demo-play')!.addEventListener('click', (event) => {
  demo.classList.remove('pointer-events-none');
  // The button is about to vanish under the keyboard focus, which would otherwise fall back to the page.
  demo.focus();
  (event.currentTarget as HTMLElement).remove();
});
