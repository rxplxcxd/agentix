/** Minimale Typen für die genutzte Playwright-API (Playwright wird zur Laufzeit geladen, nicht gebündelt). */
declare module 'playwright' {
  export interface ConsoleMessage { type(): string; text(): string }
  export interface Download { suggestedFilename(): string; saveAs(path: string): Promise<void> }
  export interface Response { status(): number }
  export interface Locator { allInnerTexts(): Promise<string[]> }
  export interface Page {
    goto(url: string, options?: Record<string, unknown>): Promise<Response | null>;
    waitForLoadState(state: string, options?: Record<string, unknown>): Promise<void>;
    title(): Promise<string>;
    url(): string;
    evaluate<T>(fn: () => T): Promise<T>;
    screenshot(options: Record<string, unknown>): Promise<Buffer>;
    click(selector: string, options?: Record<string, unknown>): Promise<void>;
    fill(selector: string, value: string, options?: Record<string, unknown>): Promise<void>;
    press(selector: string, key: string): Promise<void>;
    waitForSelector(selector: string, options?: Record<string, unknown>): Promise<unknown>;
    waitForTimeout(ms: number): Promise<void>;
    waitForEvent(event: 'download', options?: Record<string, unknown>): Promise<Download>;
    locator(selector: string): Locator;
    on(event: 'console', handler: (message: ConsoleMessage) => void): void;
    on(event: 'pageerror', handler: (error: Error) => void): void;
    isClosed(): boolean;
  }
  export interface BrowserContext { newPage(): Promise<Page>; close(): Promise<void> }
  export interface Browser { newContext(options?: Record<string, unknown>): Promise<BrowserContext>; close(): Promise<void> }
  export const chromium: { launch(options?: Record<string, unknown>): Promise<Browser> };
}
