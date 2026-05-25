![公众号封面](./report-cover.jpg)

**一行命令，让 PI 编程助手接入 DeepSeek、Kimi等任何大模型。**

---

## 日常工作为什么用pi？
1. claudecode、codex是之前的最爱，他们适配自家模型 opus/sonnet、gpt系列非常好，但是`贵`
2. PI 最近很火，是openclaw的底层智能体
3. deepseek v4和kimi 2.6以及glm等国产模型便宜能打

所以我开发了pimodel，能帮助用户方便的配置模型给pi，不用再手写JSON配置文件，也适合没有编程基础的同学。

**pimodel 把复杂的配置过程变成三步交互**：

1. 输入 API 地址
2. 输入 API Key
3. 选择想用的模型

---

## 快速上手

### 第一步：准备 API Key

去任意一个平台充值并获取 API Key：

- **DeepSeek**：https://platform.deepseek.com （便宜好用）
- **LangRouter**：https://langrouter.ai （聚合多家模型kimi、gpt等，不怕封号）

### 第二步：安装工具

```bash
# 安装 Node.js（如果还没装）
# Windows/Mac: 去 https://nodejs.org 下载安装包
# Linux/跨平台推荐用 conda: conda install -c conda-forge nodejs

# 安装 PI 智能体
npm install -g pi-coding-agent

# 安装 pimodel
npm install -g @seqyuan/pimodel
```

### 第三步：配置模型

```bash
pimodel
```

按提示操作：

1. **输入 Base URL**（例如 DeepSeek 的是 `https://api.deepseek.com`；langrouter的是 `https://api.langrouter.ai`）
2. **输入 API Key**（刚才申请的）
3. **起个名字**（比如 `deepseek`）
4. **用空格键选择模型**，回车确认

如果在多个平台购买了模型，重复 `pimodel`配置步骤即可，不会覆盖之前的配置。

---

## 开始使用

在终端输入：

```bash
pi
```

然后就可以用自然语言让 AI 帮你：

- 写代码、改代码
- 查资料、解释代码
- 调试错误、优化性能

**如果配置了多个模型**，输入 `/model` 可以随时切换。

---

## 项目地址

GitHub：https://github.com/seqyuan/pimodel

