# @tarness/dsh-harness-session-registry

## Summary

把一个会话绑定到服务其模型的那个引擎，并且让这个绑定只作用于该会话。模型没变就复用正在跑的引擎；引擎支持改模型就原地换；换了引擎就先释放旧的再启动新的。同一会话的并发绑定会合并成一次启动，连点两下不会拉起两个进程。以 `ctx.harnessSessions` 暴露。

## Model Experience

### 把会话绑到引擎上

#### What the model sees

什么都看不到。引擎选择是宿主根据用户选的模型做的决定，所以工具 schema、提示词段落、系统文本都不会变。引擎会话里的模型只收到宿主通过 `HarnessSession.send` 转发过去的轮次。

#### Token effect

没有直接影响。注册表只转发拿到的请求，从不改写提示词，所以一轮的 token 数完全由引擎自己构建。

#### KV Cache effect

复用才是保护缓存的关键：同模型重复 `bind` 返回已有会话而不是新起一个，引擎自己的前缀缓存因此保持温热。支持改模型的引擎在换模型时也会保留进程，代价是引擎内部在模型名变化时自己的处理。

## Known Limitations and Deferred Work

- 注册表不驱动主对话 loop。它只拥有绑定；把绑定接进 `packages/core/agent-loop` 仍然需要一个读取 `ctx.harnessSessions` 的 `Agent` 实现。
- 会话结束时释放最后一个绑定是调用方的责任。这里没有订阅会话生命周期事件，因为那套词汇属于会话服务。
- 跨引擎重绑只报告 `plan.mode: 'handoff'`，不生成交接说明。需要配合 `@tarness/dsh-harness-handoff` 使用。
