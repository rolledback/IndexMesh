declare const DEVELOPMENT: boolean;

interface Window {
  resetTestCompletion?: () => Promise<void>;
}
