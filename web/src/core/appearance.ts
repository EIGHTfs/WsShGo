// 外观偏好相关的共享常量：内置字体栈与 CSS 变量写入逻辑。
// 字体族在 xterm（canvas 绘制）与整个界面之间必须一致，集中定义避免两处漂移。
import type { Preferences } from "../core/types";

export interface BuiltinFontOption {
  label: string;
  css: string;
}

// 等宽字体列表：终端必须用等宽字体，否则 xterm 字符宽度算错、字被拉散。
export const BUILTIN_FONTS: BuiltinFontOption[] = [
  { label: "JetBrains Mono", css: '"JetBrains Mono", "Cascadia Code", Menlo, Consolas, monospace' },
  { label: "Cascadia Code", css: '"Cascadia Code", "JetBrains Mono", Menlo, Consolas, monospace' },
  { label: "Fira Code", css: '"Fira Code", Menlo, Consolas, monospace' },
  { label: "SF Mono / Menlo", css: '"SFMono-Regular", Menlo, Consolas, monospace' },
  { label: "Consolas", css: "Consolas, Menlo, monospace" },
  { label: "DejaVu Sans Mono", css: '"DejaVu Sans Mono", Menlo, Consolas, monospace' },
  { label: "Courier New", css: '"Courier New", Courier, monospace' },
  { label: "系统等宽", css: "ui-monospace, monospace" },
];

// 自定义字体在偏好里的前缀：custom:<上传文件名>，与后端存储约定一致。
export const CUSTOM_FONT_PREFIX = "custom:";
const CUSTOM_FONT_FAMILY_PREFIX = "WsshCustom_";

// resolveFontFamily 把偏好里的 font_family 解析为可直接给 xterm / CSS 用的字体栈。
export function resolveFontFamily(fontFamily: string): string {
  if (fontFamily.startsWith(CUSTOM_FONT_PREFIX)) {
    const fileName = fontFamily.slice(CUSTOM_FONT_PREFIX.length);
    const familyName = customFontFamilyName(fileName);
    return `"${familyName}", ${BUILTIN_FONTS[0].css}`;
  }
  const matched = BUILTIN_FONTS.find((font) => font.label === fontFamily);
  return matched ? matched.css : BUILTIN_FONTS[0].css;
}

// customFontFamilyName 把文件名转成合法的 font-family 名（去掉扩展名与非法字符）。
export function customFontFamilyName(fileName: string): string {
  const baseName = fileName.replace(/\.[^.]+$/, "");
  const safeName = baseName.replace(/[^A-Za-z0-9_-]/g, "_");
  return `${CUSTOM_FONT_FAMILY_PREFIX}${safeName}`;
}

// applyCustomFontFace 为上传的字体动态注册 @font-face，使 xterm 能测量并绘制它。
export function applyCustomFontFace(fileName: string): void {
  if (!fileName) {
    return;
  }
  const styleId = "wsshgo-custom-font-face";
  let styleElement = document.getElementById(styleId) as HTMLStyleElement | null;
  if (!styleElement) {
    styleElement = document.createElement("style");
    styleElement.id = styleId;
    document.head.appendChild(styleElement);
  }
  const familyName = customFontFamilyName(fileName);
  const extension = fileName.split(".").pop()?.toLowerCase() ?? "woff2";
  const formatMap: Record<string, string> = {
    woff2: "woff2",
    woff: "woff",
    ttf: "truetype",
    otf: "opentype",
  };
  const format = formatMap[extension] ?? "woff2";
  styleElement.textContent = `@font-face { font-family: "${familyName}"; src: url("/assets/fonts/${encodeURIComponent(fileName)}") format("${format}"); font-display: swap; }`;
}

// applyPreferencesToRoot 把偏好映射到 CSS 变量与自定义字体，供整页背景层消费。
export function applyPreferencesToRoot(preferences: Preferences): void {
  const root = document.documentElement;
  root.style.setProperty("--wssh-font-mono", resolveFontFamily(preferences.font_family));
  root.style.setProperty("--wssh-terminal-font-size", `${preferences.font_size}px`);
  root.style.setProperty("--wssh-terminal-line-height", String(preferences.line_height));
  root.style.setProperty("--wssh-bg-blur", `${preferences.background_blur}px`);
  root.style.setProperty("--wssh-bg-opacity", String(preferences.background_opacity));
  root.style.setProperty("--wssh-bg-overlay", String(preferences.background_overlay));
  if (preferences.font_family.startsWith(CUSTOM_FONT_PREFIX)) {
    applyCustomFontFace(preferences.font_family.slice(CUSTOM_FONT_PREFIX.length));
  }
}
