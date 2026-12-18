// Bridge exposed by the Electron preload script. Undefined in a plain browser.
interface AnyGrabDesktopBridge {
  readonly desktop: true;
  readonly version: string;
  pickFolder: () => Promise<string | null>;
  reveal: (path: string) => Promise<boolean>;
  setMinimizeToTray: (value: boolean) => void;
  openExternal: (url: string) => void;
  /** Persistent store backed by a JSON file in the Electron userData folder. */
  storage: {
    get: () => string | null;
    set: (value: string) => void;
  };
}

declare global {
  interface Window {
    anygrab?: AnyGrabDesktopBridge;
  }
}

export {};
