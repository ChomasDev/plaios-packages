declare module "#vendor/build/vite.js" {
  export function createBrowserViteConfig(options: Record<string, unknown>): import("vite").InlineConfig;
}

declare module "#vendor/server/providers/local.js" {
  export function localProviderPlugins(options: {
    embedded: {
      googleMapsApiKey?: string;
      openAiApiKey?: string;
    };
  }): import("vite").PluginOption[];
}

declare module "#vendor/server/standalone/api-not-found.js" {
  export function apiNotFoundPlugin(): import("vite").PluginOption;
}
