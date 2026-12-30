import { useCallback, useEffect, useRef, useState } from "react";
import { savePreferences, uploadAsset } from "../core/api";
import type { Preferences } from "../core/types";
import { BUILTIN_FONTS, CUSTOM_FONT_PREFIX, buildTerminalTextShadow, resolveFontFamily } from "../core/appearance";
import { RefreshIcon, UploadIcon } from "./Icons";

// 滑块范围与后端 prefs.Store 的校验范围保持一致。
const FONT_SIZE_MIN = 10;
const FONT_SIZE_MAX = 24;
const LINE_HEIGHT_MIN = 1.0;
const LINE_HEIGHT_MAX = 2.0;
const LINE_HEIGHT_STEP = 0.1;
const BLUR_MIN = 0;
const BLUR_MAX = 24;
const OPACITY_MIN = 0.1;
const OPACITY_MAX = 1.0;
const OPACITY_STEP = 0.05;
const OVERLAY_MIN = 0;
const OVERLAY_MAX = 0.8;
const OVERLAY_STEP = 0.05;
const SAVE_DEBOUNCE_MS = 300;
// 终端文字描边粗细范围（与后端 prefs 校验一致）。
const STROKE_WIDTH_MIN = 0;
const STROKE_WIDTH_MAX = 2;
const STROKE_WIDTH_STEP = 0.1;
// 未设置文字颜色时颜色选择器的显示值（浅色主题默认前景色）。
const DEFAULT_TEXT_PREVIEW_COLOR = "#e6edf3";

// 背景模式选项：solid 纯色 / image 上传图 / 两种轻量 CSS 动画。
const BACKGROUND_MODES = [
  { value: "solid", label: "纯色" },
  { value: "image", label: "图片" },
  { value: "animated-gradient", label: "渐变流光" },
  { value: "animated-grid", label: "网格流动" },
] as const;

// 触摸按键栏显示模式：auto 仅触摸设备显示，on 始终显示，off 隐藏。
const KEYBAR_MODES = [
  { value: "auto", label: "自动" },
  { value: "on", label: "显示" },
  { value: "off", label: "隐藏" },
] as const;

// 可视化外观设置面板：所有调节实时生效并防抖保存到后端 JSON。
export default function SettingsPanel({ preferences, onChange }: {
  preferences: Preferences;
  onChange: (next: Preferences) => void;
}) {
  const [uploadedFonts, setUploadedFonts] = useState<string[]>([]);
  const [uploadedBackgrounds, setUploadedBackgrounds] = useState<string[]>([]);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const fontInputRef = useRef<HTMLInputElement | null>(null);
  const backgroundInputRef = useRef<HTMLInputElement | null>(null);
  const saveTimerRef = useRef<number | null>(null);

  // 把改动实时通知外层预览，同时防抖保存到后端（300ms 内连续拖动只写一次）。
  const update = useCallback(
    (patch: Partial<Preferences>) => {
      const next = { ...preferences, ...patch };
      onChange(next);
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
      saveTimerRef.current = window.setTimeout(() => {
        savePreferences(next).catch(() => setErrorMessage("保存偏好失败"));
      }, SAVE_DEBOUNCE_MS);
    },
    [preferences, onChange],
  );

  useEffect(() => {
    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
    };
  }, []);

  const handleUpload = async (kind: "font" | "background", file: File | undefined) => {
    if (!file) {
      return;
    }
    setIsUploading(true);
    setErrorMessage(null);
    try {
      const result = await uploadAsset(kind, file);
      if (kind === "font") {
        setUploadedFonts((current) => [...current.filter((name) => name !== result.name), result.name]);
        update({ font_family: `${CUSTOM_FONT_PREFIX}${result.name}` });
      } else {
        setUploadedBackgrounds((current) => [...current.filter((name) => name !== result.name), result.name]);
        update({ background_mode: "image", background_image: result.path });
      }
    } catch {
      setErrorMessage("上传失败：仅支持 ≤8MB 的字体或图片文件");
    } finally {
      setIsUploading(false);
      if (fontInputRef.current) fontInputRef.current.value = "";
      if (backgroundInputRef.current) backgroundInputRef.current.value = "";
    }
  };

  const customFontSelected = preferences.font_family.startsWith(CUSTOM_FONT_PREFIX);
  const selectedFontName = customFontSelected ? preferences.font_family.slice(CUSTOM_FONT_PREFIX.length) : "";
  const fontOptions = [
    ...BUILTIN_FONTS.map((font) => ({ value: font.label, label: font.label })),
    ...uploadedFonts.map((name) => ({ value: `${CUSTOM_FONT_PREFIX}${name}`, label: `自定义 · ${name.replace(/\.[^.]+$/, "")}` })),
  ];

  return (
    <div style={{ display: "grid", gridTemplateRows: "auto 1fr", height: "100%", minHeight: 0 }}>
      <div style={{ display: "flex", alignItems: "center", padding: "var(--wssh-space-2) var(--wssh-space-3)", borderBottom: "1px solid var(--wssh-line)" }}>
        <strong style={{ fontSize: "var(--wssh-text-sm)" }}>外观设置</strong>
        <button
          type="button"
          title="恢复默认"
          onClick={() => update({
            font_family: BUILTIN_FONTS[0].label,
            font_size: 14,
            line_height: 1.2,
            background_mode: "solid",
            background_image: "",
            background_blur: 0,
            background_opacity: 1.0,
            background_overlay: 0,
            text_color: "",
            text_color_override_ansi: false,
            text_stroke_enabled: false,
            text_stroke_color: "#000000",
            text_stroke_width: 1,
            touch_keybar_mode: "auto",
          })}
          style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 4, background: "transparent", color: "var(--wssh-muted)", border: "1px solid var(--wssh-line)", borderRadius: "var(--wssh-radius-sm)", padding: "2px var(--wssh-space-2)", cursor: "pointer", fontSize: "var(--wssh-text-xs)" }}
        >
          <RefreshIcon size={12} /> 默认
        </button>
      </div>

      <div style={{ overflow: "auto", padding: "var(--wssh-space-3)", display: "grid", gap: "var(--wssh-space-4)", alignContent: "start" }}>
        {errorMessage && <div style={{ color: "var(--wssh-danger)", fontSize: "var(--wssh-text-xs)" }}>{errorMessage}</div>}

        {/* 字体区 */}
        <Section title="字体">
          <label style={fieldLabelStyle}>
            字体族
            <select
              value={preferences.font_family}
              onChange={(event) => update({ font_family: event.target.value })}
              style={selectStyle}
            >
              {fontOptions.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          </label>
          <div
            style={{
              fontFamily: resolveFontFamily(preferences.font_family),
              fontSize: `${preferences.font_size}px`,
              lineHeight: preferences.line_height,
              padding: "var(--wssh-space-2)",
              background: "var(--wssh-surface-2)",
              borderRadius: "var(--wssh-radius-sm)",
              border: "1px solid var(--wssh-line)",
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
              color: preferences.text_color || undefined,
              textShadow: buildTerminalTextShadow(preferences),
            }}
          >
            root@SA6400:~# 0123456789 中文预览
          </div>
          <input
            ref={fontInputRef}
            type="file"
            accept=".woff2,.woff,.ttf,.otf"
            style={{ display: "none" }}
            onChange={(event) => handleUpload("font", event.target.files?.[0])}
          />
          <button
            type="button"
            disabled={isUploading}
            onClick={() => fontInputRef.current?.click()}
            style={uploadButtonStyle(isUploading)}
          >
            <UploadIcon size={14} /> {isUploading ? "上传中…" : "上传字体 (woff2/ttf/otf)"}
          </button>
          {customFontSelected && <div style={{ color: "var(--wssh-muted)", fontSize: "var(--wssh-text-xs)" }}>当前自定义：{selectedFontName}</div>}
        </Section>

        {/* 行距与字号区 */}
        <Section title="排版">
          <Slider
            label="字号"
            value={preferences.font_size}
            display={`${preferences.font_size}px`}
            min={FONT_SIZE_MIN}
            max={FONT_SIZE_MAX}
            step={1}
            onChange={(value) => update({ font_size: value })}
          />
          <Slider
            label="行高 / 行间距"
            value={preferences.line_height}
            display={`${preferences.line_height.toFixed(1)}×`}
            min={LINE_HEIGHT_MIN}
            max={LINE_HEIGHT_MAX}
            step={LINE_HEIGHT_STEP}
            onChange={(value) => update({ line_height: value })}
          />
        </Section>

        {/* 终端文字颜色与描边区 */}
        <Section title="终端文字">
          <label style={fieldLabelStyle}>
            文字颜色
            <div style={{ display: "flex", alignItems: "center", gap: "var(--wssh-space-2)" }}>
              <input
                type="color"
                value={preferences.text_color || DEFAULT_TEXT_PREVIEW_COLOR}
                onChange={(event) => update({ text_color: event.target.value })}
                style={{ width: 40, height: 26, padding: 0, border: "1px solid var(--wssh-line)", borderRadius: "var(--wssh-radius-sm)", background: "transparent", cursor: "pointer" }}
              />
              <span style={{ color: "var(--wssh-muted)", fontSize: "var(--wssh-text-xs)" }}>
                {preferences.text_color || "跟随主题默认"}
              </span>
              <button
                type="button"
                onClick={() => update({ text_color: "" })}
                style={{ marginLeft: "auto", background: "transparent", color: "var(--wssh-muted)", border: "1px solid var(--wssh-line)", borderRadius: "var(--wssh-radius-sm)", padding: "2px var(--wssh-space-2)", cursor: "pointer", font: "inherit", fontSize: "var(--wssh-text-xs)" }}
              >
                用默认
              </button>
            </div>
          </label>
          <label style={{ display: "flex", alignItems: "center", gap: "var(--wssh-space-2)", color: "var(--wssh-muted)", fontSize: "var(--wssh-text-xs)", cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={preferences.text_color_override_ansi}
              onChange={(event) => update({ text_color_override_ansi: event.target.checked })}
            />
            覆盖 ANSI 彩色（统一为上面的文字颜色）
          </label>
          <label style={{ display: "flex", alignItems: "center", gap: "var(--wssh-space-2)", color: "var(--wssh-muted)", fontSize: "var(--wssh-text-xs)", cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={preferences.text_stroke_enabled}
              onChange={(event) => update({ text_stroke_enabled: event.target.checked })}
            />
            启用文字描边
          </label>
          {preferences.text_stroke_enabled && (
            <>
              <label style={fieldLabelStyle}>
                描边颜色
                <input
                  type="color"
                  value={preferences.text_stroke_color || "#000000"}
                  onChange={(event) => update({ text_stroke_color: event.target.value })}
                  style={{ width: 40, height: 26, padding: 0, border: "1px solid var(--wssh-line)", borderRadius: "var(--wssh-radius-sm)", background: "transparent", cursor: "pointer" }}
                />
              </label>
              <Slider
                label="描边粗细"
                value={preferences.text_stroke_width}
                display={`${preferences.text_stroke_width.toFixed(1)}px`}
                min={STROKE_WIDTH_MIN}
                max={STROKE_WIDTH_MAX}
                step={STROKE_WIDTH_STEP}
                onChange={(value) => update({ text_stroke_width: value })}
              />
            </>
          )}
        </Section>

        {/* 触摸按键栏显示模式：auto 仅触摸设备、on 始终显示、off 隐藏 */}
        <Section title="触摸按键栏">
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: "var(--wssh-space-1)" }}>
            {KEYBAR_MODES.map((mode) => (
              <button
                key={mode.value}
                type="button"
                onClick={() => update({ touch_keybar_mode: mode.value })}
                style={{
                  background: preferences.touch_keybar_mode === mode.value ? "var(--wssh-accent-soft)" : "transparent",
                  color: preferences.touch_keybar_mode === mode.value ? "var(--wssh-accent)" : "var(--wssh-muted)",
                  border: "1px solid var(--wssh-line)",
                  borderRadius: "var(--wssh-radius-sm)",
                  padding: "var(--wssh-space-2)",
                  cursor: "pointer",
                  font: "inherit",
                  fontSize: "var(--wssh-text-xs)",
                }}
              >
                {mode.label}
              </button>
            ))}
          </div>
        </Section>

        {/* 背景区 */}
        <Section title="背景">
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "var(--wssh-space-1)" }}>
            {BACKGROUND_MODES.map((mode) => (
              <button
                key={mode.value}
                type="button"
                onClick={() => update({ background_mode: mode.value })}
                style={{
                  background: preferences.background_mode === mode.value ? "var(--wssh-accent-soft)" : "transparent",
                  color: preferences.background_mode === mode.value ? "var(--wssh-accent)" : "var(--wssh-muted)",
                  border: "1px solid var(--wssh-line)",
                  borderRadius: "var(--wssh-radius-sm)",
                  padding: "var(--wssh-space-2)",
                  cursor: "pointer",
                  font: "inherit",
                  fontSize: "var(--wssh-text-xs)",
                }}
              >
                {mode.label}
              </button>
            ))}
          </div>
          <input
            ref={backgroundInputRef}
            type="file"
            accept=".png,.jpg,.jpeg,.webp,.gif"
            style={{ display: "none" }}
            onChange={(event) => handleUpload("background", event.target.files?.[0])}
          />
          <button
            type="button"
            disabled={isUploading}
            onClick={() => backgroundInputRef.current?.click()}
            style={uploadButtonStyle(isUploading)}
          >
            <UploadIcon size={14} /> {isUploading ? "上传中…" : "上传背景图"}
          </button>
          {(uploadedBackgrounds.length > 0 || preferences.background_image) && (
            <div style={{ display: "grid", gap: "var(--wssh-space-1)" }}>
              {uploadedBackgrounds.map((name) => (
                <button
                  key={name}
                  type="button"
                  onClick={() => update({ background_mode: "image", background_image: `/assets/backgrounds/${name}` })}
                  style={{
                    textAlign: "left",
                    background: preferences.background_image.endsWith(name) ? "var(--wssh-accent-soft)" : "transparent",
                    color: "var(--wssh-fg)",
                    border: "1px solid var(--wssh-line)",
                    borderRadius: "var(--wssh-radius-sm)",
                    padding: "var(--wssh-space-1) var(--wssh-space-2)",
                    cursor: "pointer",
                    font: "inherit",
                    fontSize: "var(--wssh-text-xs)",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {name}
                </button>
              ))}
            </div>
          )}
          <Slider
            label="背景模糊"
            value={preferences.background_blur}
            display={`${preferences.background_blur}px`}
            min={BLUR_MIN}
            max={BLUR_MAX}
            step={1}
            onChange={(value) => update({ background_blur: value })}
          />
          <Slider
            label="背景透明度"
            value={preferences.background_opacity}
            display={`${Math.round(preferences.background_opacity * 100)}%`}
            min={OPACITY_MIN}
            max={OPACITY_MAX}
            step={OPACITY_STEP}
            onChange={(value) => update({ background_opacity: value })}
          />
          <Slider
            label="暗色蒙版"
            value={preferences.background_overlay}
            display={`${Math.round(preferences.background_overlay * 100)}%`}
            min={OVERLAY_MIN}
            max={OVERLAY_MAX}
            step={OVERLAY_STEP}
            onChange={(value) => update({ background_overlay: value })}
          />
        </Section>
      </div>
    </div>
  );
}

// Section 是设置分组容器。
function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div style={{ display: "grid", gap: "var(--wssh-space-2)" }}>
      <div style={{ color: "var(--wssh-muted)", fontSize: "var(--wssh-text-xs)", letterSpacing: "0.08em", borderBottom: "1px solid var(--wssh-line)", paddingBottom: "var(--wssh-space-1)" }}>
        {title}
      </div>
      {children}
    </div>
  );
}

// Slider 是带实时数值显示的调节滑块。
function Slider({ label, value, display, min, max, step, onChange }: {
  label: string; value: number; display: string; min: number; max: number; step: number;
  onChange: (value: number) => void;
}) {
  return (
    <label style={{ display: "grid", gap: "2px", fontSize: "var(--wssh-text-xs)" }}>
      <span style={{ display: "flex", justifyContent: "space-between", color: "var(--wssh-muted)" }}>
        <span>{label}</span>
        <span style={{ color: "var(--wssh-fg)" }}>{display}</span>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        style={{ width: "100%", accentColor: "var(--wssh-accent)", cursor: "pointer" }}
      />
    </label>
  );
}

const fieldLabelStyle: React.CSSProperties = {
  display: "grid",
  gap: "var(--wssh-space-1)",
  color: "var(--wssh-muted)",
  fontSize: "var(--wssh-text-xs)",
};

const selectStyle: React.CSSProperties = {
  width: "100%",
  padding: "var(--wssh-space-2)",
  background: "var(--wssh-surface-2)",
  color: "var(--wssh-fg)",
  border: "1px solid var(--wssh-line)",
  borderRadius: "var(--wssh-radius-sm)",
  font: "inherit",
  fontSize: "var(--wssh-text-sm)",
};

function uploadButtonStyle(isDisabled: boolean): React.CSSProperties {
  return {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    width: "100%",
    padding: "var(--wssh-space-2)",
    background: "transparent",
    color: isDisabled ? "var(--wssh-line)" : "var(--wssh-accent)",
    border: "1px dashed var(--wssh-line)",
    borderRadius: "var(--wssh-radius-sm)",
    cursor: isDisabled ? "not-allowed" : "pointer",
    font: "inherit",
    fontSize: "var(--wssh-text-xs)",
  };
}
