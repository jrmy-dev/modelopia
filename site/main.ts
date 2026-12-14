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
  (event.currentTarget as HTMLElement).remove();
});
