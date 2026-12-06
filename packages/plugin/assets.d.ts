/**
 * Optional ambient module declarations for assets bundled by `oaks pack` / `oaks-pack.mjs`.
 * Add `/// <reference types="@oaksjs/plugin/assets" />` or `import type {} from '@oaksjs/plugin/assets';`
 * so `tsc --noEmit` resolves `.css`, `.svg`, image, and font imports cleanly with zero bundler warnings.
 */
declare module '*.css' {
  const css: string;
  export default css;
}

declare module '*.svg' {
  const svg: string;
  export default svg;
}

declare module '*.png' {
  const dataUrl: string;
  export default dataUrl;
}

declare module '*.jpg' {
  const dataUrl: string;
  export default dataUrl;
}

declare module '*.jpeg' {
  const dataUrl: string;
  export default dataUrl;
}

declare module '*.webp' {
  const dataUrl: string;
  export default dataUrl;
}

declare module '*.gif' {
  const dataUrl: string;
  export default dataUrl;
}

declare module '*.woff' {
  const dataUrl: string;
  export default dataUrl;
}

declare module '*.woff2' {
  const dataUrl: string;
  export default dataUrl;
}

declare module '*.ttf' {
  const dataUrl: string;
  export default dataUrl;
}
