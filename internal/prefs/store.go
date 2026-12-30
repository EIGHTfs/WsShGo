// Package prefs 保存界面外观偏好（JSON 权威）。
// 结构化配置落盘到数据目录的 ui-prefs.json，前端通过 /api/prefs 消费，
// 不依赖各浏览器的 localStorage；上传的字体与图片单独存 data/fonts、data/backgrounds。
package prefs

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sync"
)

const (
	// 偏好文件名（位于数据目录）。
	prefsFileName = "ui-prefs.json"
	// 上传资源的目录名。
	fontsDirectoryName       = "fonts"
	backgroundsDirectoryName = "backgrounds"
	// 上传文件大小上限：8MB，防大文件拖垮 NAS 磁盘。
	maxUploadBytes = 8 * 1024 * 1024
)

// Preferences 是外观偏好的完整结构。
// 字体族用内置名或 "custom:<文件名>"；背景模式见 BackgroundMode* 常量。
type Preferences struct {
	FontFamily        string  `json:"font_family"`
	FontSize          int     `json:"font_size"`
	LineHeight        float64 `json:"line_height"`
	BackgroundMode    string  `json:"background_mode"`
	BackgroundImage   string  `json:"background_image"`
	BackgroundBlur    int     `json:"background_blur"`
	BackgroundOpacity float64 `json:"background_opacity"`
	BackgroundOverlay float64 `json:"background_overlay"`
	// TextColor 是终端文字颜色（#rrggbb）；空串表示沿用主题默认前景色。
	TextColor string `json:"text_color"`
	// TextColorOverrideAnsi 开启后把 ANSI 16 色也统一成 TextColor，默认关闭以保留 ls/vim 的语义配色。
	TextColorOverrideAnsi bool `json:"text_color_override_ansi"`
	// TextStrokeEnabled 控制终端文字描边开关（DOM 渲染器下由文本层 text-shadow 实现）。
	TextStrokeEnabled bool `json:"text_stroke_enabled"`
	// TextStrokeColor 是描边颜色（#rrggbb）。
	TextStrokeColor string `json:"text_stroke_color"`
	// TextStrokeWidth 是描边粗细（像素），0 表示无描边。
	TextStrokeWidth float64 `json:"text_stroke_width"`
	// TouchKeybarMode 控制触摸按键栏显示：auto=仅触摸设备、on=始终显示、off=隐藏。
	TouchKeybarMode string `json:"touch_keybar_mode"`
}

// 背景模式常量：solid=纯色，image=上传图片，animated-gradient=渐变流光，animated-grid=网格流动。
const (
	BackgroundModeSolid            = "solid"
	BackgroundModeImage            = "image"
	BackgroundModeAnimatedGradient = "animated-gradient"
	BackgroundModeAnimatedGrid     = "animated-grid"
)

// 默认值：与 tokens.css 的 PVE 深蓝基底和 TerminalView 当前字号/行高一致。
const (
	DefaultFontFamily        = "JetBrains Mono"
	DefaultFontSize          = 14
	DefaultLineHeight        = 1.2
	DefaultBackgroundMode    = BackgroundModeSolid
	DefaultBackgroundBlur    = 0
	DefaultBackgroundOpacity = 1.0
	DefaultBackgroundOverlay = 0.0
	MinFontSize              = 10
	MaxFontSize              = 24
	MinLineHeight            = 1.0
	MaxLineHeight            = 2.0
	MinBackgroundBlur        = 0
	MaxBackgroundBlur        = 24
	MinBackgroundOpacity     = 0.1
	MaxBackgroundOpacity     = 1.0
	MinBackgroundOverlay     = 0.0
	MaxBackgroundOverlay     = 0.8
	// 终端文字描边：0 表示不描边；上限 2px，再粗会糊掉小字号等宽字形。
	MinTextStrokeWidth       = 0.0
	MaxTextStrokeWidth       = 2.0
	DefaultTextStrokeWidth   = 1.0
	// 默认描边色用近黑，配合浅色文字在深色背景上有轮廓感。
	DefaultTextStrokeColor   = "#000000"
	// 触摸按键栏显示模式：auto 只在触摸设备显示，on 始终显示，off 始终隐藏。
	TouchKeybarModeAuto = "auto"
	TouchKeybarModeOn   = "on"
	TouchKeybarModeOff  = "off"
	DefaultTouchKeybarMode = TouchKeybarModeAuto
)

// Default 返回默认偏好。
func Default() Preferences {
	return Preferences{
		FontFamily:        DefaultFontFamily,
		FontSize:          DefaultFontSize,
		LineHeight:        DefaultLineHeight,
		BackgroundMode:    DefaultBackgroundMode,
		BackgroundBlur:    DefaultBackgroundBlur,
		BackgroundOpacity: DefaultBackgroundOpacity,
		BackgroundOverlay: DefaultBackgroundOverlay,
		TextColor:         "",
		TextStrokeColor:   DefaultTextStrokeColor,
		TextStrokeWidth:   DefaultTextStrokeWidth,
		TouchKeybarMode:   DefaultTouchKeybarMode,
	}
}

// Store 管理偏好文件与上传资源目录。
type Store struct {
	mu             sync.Mutex
	filePath       string
	fontsDir       string
	backgroundsDir string
}

// NewStore 创建存储并确保上传目录存在。
func NewStore(dataDir string) (*Store, error) {
	fontsDir := filepath.Join(dataDir, fontsDirectoryName)
	backgroundsDir := filepath.Join(dataDir, backgroundsDirectoryName)
	for _, directory := range []string{dataDir, fontsDir, backgroundsDir} {
		if err := os.MkdirAll(directory, 0o700); err != nil {
			return nil, err
		}
	}
	return &Store{
		filePath:       filepath.Join(dataDir, prefsFileName),
		fontsDir:       fontsDir,
		backgroundsDir: backgroundsDir,
	}, nil
}

// Load 读取偏好；文件不存在或损坏时返回默认值。
func (store *Store) Load() Preferences {
	store.mu.Lock()
	defer store.mu.Unlock()
	raw, err := os.ReadFile(store.filePath)
	if err != nil {
		return Default()
	}
	loaded := Default()
	if json.Unmarshal(raw, &loaded) != nil {
		return Default()
	}
	return loaded.normalize()
}

// Save 原子写入偏好，写入前做边界校验与钳制。
func (store *Store) Save(input Preferences) (Preferences, error) {
	normalized := input.normalize()
	encoded, err := json.MarshalIndent(normalized, "", "  ")
	if err != nil {
		return Preferences{}, err
	}
	store.mu.Lock()
	defer store.mu.Unlock()
	temporaryPath := store.filePath + ".tmp"
	if err := os.WriteFile(temporaryPath, encoded, 0o600); err != nil {
		return Preferences{}, err
	}
	if err := os.Rename(temporaryPath, store.filePath); err != nil {
		return Preferences{}, err
	}
	return normalized, nil
}

// FontsDir 返回上传字体目录。
func (store *Store) FontsDir() string { return store.fontsDir }

// BackgroundsDir 返回上传背景目录。
func (store *Store) BackgroundsDir() string { return store.backgroundsDir }

// MaxUploadBytes 返回上传文件大小上限，供 HTTP handler 校验。
func MaxUploadBytes() int64 { return maxUploadBytes }

// normalize 把数值钳制在允许范围，并规整背景模式；未知模式退回纯色。
func (preferences Preferences) normalize() Preferences {
	preferences.FontSize = clampInt(preferences.FontSize, MinFontSize, MaxFontSize)
	preferences.LineHeight = clampFloat(preferences.LineHeight, MinLineHeight, MaxLineHeight)
	preferences.BackgroundBlur = clampInt(preferences.BackgroundBlur, MinBackgroundBlur, MaxBackgroundBlur)
	preferences.BackgroundOpacity = clampFloat(preferences.BackgroundOpacity, MinBackgroundOpacity, MaxBackgroundOpacity)
	preferences.BackgroundOverlay = clampFloat(preferences.BackgroundOverlay, MinBackgroundOverlay, MaxBackgroundOverlay)
	switch preferences.BackgroundMode {
	case BackgroundModeSolid, BackgroundModeImage, BackgroundModeAnimatedGradient, BackgroundModeAnimatedGrid:
	default:
		preferences.BackgroundMode = BackgroundModeSolid
	}
	if preferences.FontFamily == "" {
		preferences.FontFamily = DefaultFontFamily
	}
	preferences.TextColor = normalizeHexColor(preferences.TextColor)
	preferences.TextStrokeColor = normalizeHexColor(preferences.TextStrokeColor)
	if preferences.TextStrokeColor == "" {
		preferences.TextStrokeColor = DefaultTextStrokeColor
	}
	preferences.TextStrokeWidth = clampFloat(preferences.TextStrokeWidth, MinTextStrokeWidth, MaxTextStrokeWidth)
	switch preferences.TouchKeybarMode {
	case TouchKeybarModeAuto, TouchKeybarModeOn, TouchKeybarModeOff:
	default:
		preferences.TouchKeybarMode = DefaultTouchKeybarMode
	}
	return preferences
}

// normalizeHexColor 只接受 #rrggbb，非法值一律归空，避免把任意文本写进 CSS 变量造成样式注入。
func normalizeHexColor(value string) string {
	if len(value) != 7 || value[0] != '#' {
		return ""
	}
	for index := 1; index < len(value); index++ {
		character := value[index]
		isDigit := character >= '0' && character <= '9'
		isLowerHex := character >= 'a' && character <= 'f'
		isUpperHex := character >= 'A' && character <= 'F'
		if !isDigit && !isLowerHex && !isUpperHex {
			return ""
		}
	}
	return value
}

func clampInt(value int, minimum int, maximum int) int {
	if value < minimum {
		return minimum
	}
	if value > maximum {
		return maximum
	}
	return value
}

func clampFloat(value float64, minimum float64, maximum float64) float64 {
	if value < minimum {
		return minimum
	}
	if value > maximum {
		return maximum
	}
	return value
}
