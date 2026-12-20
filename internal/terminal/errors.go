package terminal

import "errors"

var (
	// ErrTerminalNotFound 表示 termID 对应的终端不存在或已被回收。
	ErrTerminalNotFound = errors.New("terminal not found")
	// ErrTerminalClosed 表示终端已关闭，不能再写入或附着。
	ErrTerminalClosed = errors.New("terminal closed")
)
