/**
 * The title card shown over the descent.
 *
 * It doubles as the loading screen: the camera is still high over the city
 * while tiles stream in, so the card stays up until the approach is nearly
 * over, then fades. Any input dismisses it early.
 */

export interface IntroHandlers {
  /** Called when the rider asks to skip the descent. */
  readonly onSkip: () => void;
}

export class Intro {
  private readonly root: HTMLElement;
  private readonly progressBar: HTMLElement;
  private dismissed = false;

  constructor(parent: HTMLElement, handlers: IntroHandlers) {
    this.root = document.createElement('div');
    this.root.className = 'intro intro--visible';

    this.root.innerHTML = `
      <div class="intro__card">
        <p class="intro__eyebrow">Amdavad · અમદાવાદ</p>
        <h1 class="intro__title">Ride a bike through Ahmedabad</h1>
        <p class="intro__blurb">
          Drop onto the Sabarmati riverfront and ride anywhere — the pols of the
          walled city, Kankaria, Law Garden, out west past IIM.
        </p>
        <dl class="intro__controls">
          <div><dt>W</dt><dd>pedal</dd></div>
          <div><dt>S</dt><dd>brake</dd></div>
          <div><dt>A D</dt><dd>steer</dd></div>
        </dl>
        <p class="intro__touch">On a phone: hold the right half to pedal, the left half to steer.</p>
        <button class="intro__skip" type="button">Skip the fly-in</button>
        <div class="intro__progress"><span></span></div>
      </div>
    `;

    const skip = this.root.querySelector('button');
    const progressBar = this.root.querySelector<HTMLElement>('.intro__progress span');
    if (skip === null || progressBar === null) {
      throw new Error('intro markup did not build as expected');
    }

    this.progressBar = progressBar;
    skip.addEventListener('click', () => {
      handlers.onSkip();
      this.dismiss();
    });

    parent.appendChild(this.root);
  }

  /** Drive the descent progress bar, 0 to 1. */
  setProgress(fraction: number): void {
    this.progressBar.style.width = `${Math.round(Math.min(1, Math.max(0, fraction)) * 100)}%`;
  }

  dismiss(): void {
    if (this.dismissed) return;
    this.dismissed = true;
    this.root.classList.remove('intro--visible');
    // Leave the node long enough for the fade to finish, then drop it.
    window.setTimeout(() => this.root.remove(), 900);
  }

  isDismissed(): boolean {
    return this.dismissed;
  }
}
