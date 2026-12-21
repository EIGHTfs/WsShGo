// Package guard 在命令进入 SSH shell 前做危险命令拦截。
// 定位：只拦"从本网关入口发出的、命中明确规则的命令"，不充当安全边界——
// 字节流可被拆分/变量拼接绕过，也不覆盖绕过网关直连 SSH 的路径。
package guard

import (
	"encoding/json"
	"os"
	"regexp"
	"strings"
)

// Rule 是一条拦截规则。
// Pattern 是匹配串，Mode 为 contains（字面包含）或 regex（正则）。
type Rule struct {
	ID          string `json:"id"`
	Pattern     string `json:"pattern"`
	Mode        string `json:"mode"`
	Description string `json:"description"`
}

// Guard 持有已加载的规则，对命令做检查。
type Guard struct {
	rules         []Rule
	compiledRegex map[string]*regexp.Regexp
}

// LoadRules 从 JSON 文件加载规则；文件不存在时返回空规则（不拦截）。
// 规则存文件而非写死：可按需增删规则而不改代码、不重新编译。
func LoadRules(filePath string) (*Guard, error) {
	guard := &Guard{compiledRegex: make(map[string]*regexp.Regexp)}
	file, err := os.Open(filePath)
	if os.IsNotExist(err) {
		return guard, nil
	}
	if err != nil {
		return nil, err
	}
	defer file.Close()
	var rules []Rule
	if err := json.NewDecoder(file).Decode(&rules); err != nil {
		return nil, err
	}
	for _, rule := range rules {
		if rule.Mode == "regex" {
			compiled, compileErr := regexp.Compile(rule.Pattern)
			if compileErr != nil {
				continue
			}
			guard.compiledRegex[rule.ID] = compiled
		}
	}
	guard.rules = rules
	return guard, nil
}

// Check 检查命令是否命中拦截规则，命中返回规则 ID 与说明；未命中返回空串。
// 先去掉首尾空白，避免靠空格绕过字面匹配。
func (guard *Guard) Check(command string) (string, string, bool) {
	if guard == nil || len(guard.rules) == 0 {
		return "", "", false
	}
	normalized := strings.TrimSpace(command)
	for _, rule := range guard.rules {
		if rule.Mode == "regex" {
			if compiled, ok := guard.compiledRegex[rule.ID]; ok && compiled.MatchString(normalized) {
				return rule.ID, rule.Description, true
			}
			continue
		}
		if strings.Contains(normalized, rule.Pattern) {
			return rule.ID, rule.Description, true
		}
	}
	return "", "", false
}

// RuleCount 返回已加载规则数，供启动日志与自检使用。
func (guard *Guard) RuleCount() int {
	if guard == nil {
		return 0
	}
	return len(guard.rules)
}
