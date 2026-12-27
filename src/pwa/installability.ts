export type PwaInstallabilityStatus =
  | "not-installable"
  | "install-available"
  | "installing"
  | "installed"
  | "dismissed";

export interface PwaInstallabilityState {
  readonly status: PwaInstallabilityStatus;
  readonly promptRetained: boolean;
  readonly sequence: number;
}

export interface PwaInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  readonly userChoice: Promise<{ readonly outcome: "accepted" | "dismissed" }>;
}

type Listener = (state: PwaInstallabilityState) => void;

export class PwaInstallabilityController {
  private promptEvent: PwaInstallPromptEvent | null = null;
  private target: Window | null = null;
  private listeners = new Set<Listener>();
  private sequence = 0;
  private status: PwaInstallabilityStatus = "not-installable";

  private readonly beforeInstall = (event: Event) => {
    if (!isInstallPromptEvent(event)) return;
    event.preventDefault();
    this.promptEvent = event;
    this.publish("install-available");
  };

  private readonly installed = () => {
    this.promptEvent = null;
    this.publish("installed");
  };

  public connect(target: Window): () => void {
    this.disconnect();
    this.target = target;
    const standalone = typeof target.matchMedia === "function" && target.matchMedia("(display-mode: standalone)").matches;
    this.status = standalone ? "installed" : "not-installable";
    target.addEventListener("beforeinstallprompt", this.beforeInstall);
    target.addEventListener("appinstalled", this.installed);
    this.emit();
    return () => this.disconnect(target);
  }

  public subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.snapshot());
    return () => this.listeners.delete(listener);
  }

  public snapshot(): PwaInstallabilityState {
    return { status: this.status, promptRetained: this.promptEvent !== null, sequence: this.sequence };
  }

  public async prompt(): Promise<PwaInstallabilityState> {
    const event = this.promptEvent;
    if (!event) return this.snapshot();
    this.publish("installing");
    try {
      await event.prompt();
      const choice = await event.userChoice;
      if (this.promptEvent === event) this.promptEvent = null;
      this.publish(choice.outcome === "accepted" ? "installed" : "dismissed");
    } catch {
      if (this.promptEvent === event) this.promptEvent = null;
      this.publish("not-installable");
    }
    return this.snapshot();
  }

  public disconnect(expectedTarget?: Window): void {
    if (!this.target || (expectedTarget && this.target !== expectedTarget)) return;
    this.target.removeEventListener("beforeinstallprompt", this.beforeInstall);
    this.target.removeEventListener("appinstalled", this.installed);
    this.target = null;
    this.promptEvent = null;
    if (this.status === "install-available" || this.status === "installing") this.publish("not-installable");
  }

  private publish(status: PwaInstallabilityStatus): void {
    this.status = status;
    this.sequence = (this.sequence + 1) % Number.MAX_SAFE_INTEGER;
    this.emit();
  }

  private emit(): void {
    const snapshot = this.snapshot();
    for (const listener of this.listeners) listener(snapshot);
  }
}

export const pwaInstallabilityController = new PwaInstallabilityController();

function isInstallPromptEvent(value: Event): value is PwaInstallPromptEvent {
  const candidate = value as Partial<PwaInstallPromptEvent>;
  return typeof candidate.prompt === "function" && candidate.userChoice instanceof Promise;
}
