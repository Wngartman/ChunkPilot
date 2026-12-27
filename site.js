const menu = document.querySelector('#menu');
const nav = document.querySelector('#navigation');
const setMenu = open => {
  nav.classList.toggle('open', open);
  menu.setAttribute('aria-expanded', String(open));
};
document.documentElement.classList.add('js');
menu.addEventListener('click', () => setMenu(!nav.classList.contains('open')));
document.addEventListener('click', event => {
  if (!menu.contains(event.target)) setMenu(false);
});
document.addEventListener('focusin', event => {
  if (!nav.contains(event.target) && !menu.contains(event.target)) setMenu(false);
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && nav.classList.contains('open')) {
    setMenu(false);
    menu.focus();
  }
});
menu.addEventListener('keydown', event => {
  if (event.key === 'Tab' && !event.shiftKey && nav.classList.contains('open')) {
    event.preventDefault();
    nav.querySelector('a').focus();
  }
});

const choices = [...document.querySelectorAll('.tabs a')];
const caption = document.querySelector('#caption');
const shot = document.querySelector('#shot');
const enlarge = document.querySelector('#enlarge');
const dialog = document.querySelector('dialog');
const big = document.querySelector('#large-shot');
for (const [index, choice] of choices.entries()) {
  choice.addEventListener('click', event => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    for (const target of choices) target.setAttribute('aria-current', String(choice === target));
    caption.textContent = choice.dataset.caption;
    shot.alt = 'ChunkPilot ' + choice.title + ' with sample data';
    shot.src = enlarge.href = choice.href;
  });
  choice.addEventListener('keydown', event => {
    const offset = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!offset) return;
    event.preventDefault();
    const next = choices[(index + offset + choices.length) % choices.length];
    next.focus();
    next.click();
  });
}
enlarge.addEventListener('click', event => {
  if (!dialog.showModal || event.ctrlKey || event.metaKey) return;
  event.preventDefault();
  big.src = shot.src;
  big.alt = shot.alt;
  dialog.showModal();
  dialog.scrollTo(0, 0);
});
dialog.addEventListener('click', event => {
  if (event.target === dialog) dialog.close();
});
