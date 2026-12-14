import '@fontsource/bebas-neue/400.css';
import '@fontsource-variable/inter/index.css';
import './ui/styles.css';
import { App } from './app';

const root = document.querySelector<HTMLDivElement>('#app')!;
if (new URLSearchParams(location.search).has('blockpartyui')) {
  void import('./block-party-frontend').then(({ mountBlockPartyFrontend }) => {
    const frontend = mountBlockPartyFrontend(root, {
      onReady: ({ input }) => {
        const message = document.createElement('section');
        message.className = 'bp bp-support';
        const paper = document.createElement('div');
        paper.className = 'bp-paper';
        const heading = document.createElement('h2');
        heading.textContent = 'Ready to rumble!';
        const detail = document.createElement('p');
        detail.textContent = `${input === 'camera' ? 'Camera guard' : 'Keyboard'} ready. This preview covers the menu, matchup and camera check. The fight connects here in the integrated build.`;
        const back = document.createElement('button');
        back.className = 'bp-button bp-primary';
        back.textContent = 'Main menu';
        back.onclick = () => {
          message.remove();
          frontend.showMenu();
        };
        paper.append(heading, detail, back);
        message.append(paper);
        root.append(message);
      },
    });
  });
} else {
  const app = new App(root);
  Object.assign(window, { couchArena: app });
  void app.boot().catch((e: unknown) => {
    console.error(e);
    root.insertAdjacentHTML(
      'beforeend',
      `<div class="screen"><h2>Something went wrong</h2><div class="muted">${String((e as Error).message ?? e)}</div></div>`,
    );
  });
}
