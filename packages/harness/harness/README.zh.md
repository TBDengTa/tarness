---
description: "寮曟搸鑳藉姏缂濓紙harness seam锛夛細浠ュ懡鍚嶆敞鍐岃〃鍙戝竷 agent 寮曟搸锛屾牎楠屽叾澹版槑鐨勮兘鍔涳紝骞跺惎鍔ㄨ緭鍑烘爣鍑嗗寲浜嬩欢鐨勪細璇濄€?
kind: "package-reference"
---

# @tarness/dsh-harness

[English](README.md) | 涓枃

## 姒傝堪

寮曟搸缂濆畾涔変簡"浠€涔堟槸涓€涓紩鎿?浠ュ強"寮曟搸濡備綍琚彂甯?銆傚悇 Provider 浠ョǔ瀹?id 娉ㄥ唽锛屽０鏄庤嚜韬兘鍔涳紝骞惰繑鍥炰竴涓緭鍑烘爣鍑嗗寲浜嬩欢鐨勪細璇濄€俙ctx.harnesses` 鎸夊悕瀛楄В鏋愬畠浠紝骞跺湪鍚姩鍓嶇敤澹版槑鐨勮兘鍔涙牎楠屾瘡涓€涓姹傦紝鍥犳鎷掔粷鍙戠敓鍦ㄦ敞鍐岃〃杈圭晫锛岃€屼笉鏄窇鍒颁竴鍗婃墠澶辫触銆?
鍏蜂綋寮曟搸鈥斺€斿師鐢?loop銆丄CP 椹卞姩鐨?CLI銆丆odex app-server鈥斺€旈兘鍦ㄥ悇鑷殑鍖呴噷锛屼笉闇€瑕佷慨鏀硅繖浠藉绾︺€?
## 鐩綍

- [浣跨敤鏈寘](#use-this-package)
- [鐞嗚В瀹炵幇](#understand-the-implementation)
- [妯″瀷浣撻獙](#model-experience)
- [宸茬煡闄愬埗涓庡欢鏈熷伐浣淽(#known-limitations-and-deferred-work)


## 浣跨敤鏈寘

### 娉ㄥ唽涓€涓紩鎿?
```ts
import type { HarnessProvider } from '@tarness/dsh-harness'

const kimi: HarnessProvider = {
  id: 'kimi',
  family: 'moonshot',
  capabilities: {
    streaming: true,
    toolEvents: true,
    permission: 'interactive',
    resume: true,
    usage: true,
    modelOverride: true,
    mcp: true,
  },
  async start(request) {
    return kimiAcpSession(request)
  },
}

const dispose = ctx.harnesses.register(kimi)
```

### 鍚姩浼氳瘽

```ts
const session = await ctx.harnesses.start('kimi', {
  sessionId,
  cwd: workspace,
  provider: 'relay',
  model: 'kimi-k2',
  baseUrl: 'https://relay.example.com/v1',
  apiKey,
  permission: 'ask',
})

for await (const event of session.events) {
  switch (event.type) {
    case 'chunk': render(event.text); break
    case 'tool-call': showToolCard(event); break
    case 'done': closeTurn(event.reason); break
    case 'error': failTurn(event.message); break
  }
}
```

### 澹版槑鑳藉姏

| 鏍囧織 | 鍚箟 | `start()` 浼氭嫆缁濈殑鎯呭舰 |
|---|---|---|
| `streaming` | 杈撳嚭澧為噺鏂囨湰 | 鈥?|
| `toolEvents` | 杈撳嚭 `tool-call` / `tool-result` | 鈥?|
| `permission` | `none` / `interactive` / `auto` | 鍦?`none` 寮曟搸涓婅姹?`ask` |
| `resume` | 鎺ュ彈 `resumeSessionId` | 鍦ㄤ笉鍙画鎺ュ紩鎿庝笂缁帴 |
| `usage` | 杈撳嚭 token 鎴栨垚鏈?| 鈥?|
| `modelOverride` | 鎺ュ彈浼氳瘽绾?`model` | 鍦ㄥ浐瀹氭ā鍨嬪紩鎿庝笂浼犳ā鍨?|
| `mcp` | 鍙寕杞?MCP server | 鈥?|

### 鏍囧噯鍖栦簨浠?
| 浜嬩欢 | 鎼哄甫 |
|---|---|
| `chunk` | 鍔╂墜鏂囨湰澧為噺 |
| `tool-call` | 璋冪敤 id銆佸伐鍏峰悕銆佸叆鍙?|
| `tool-result` | 璋冪敤 id銆佽緭鍑恒€侀敊璇爣蹇?|
| `permission` | 璇锋眰 id銆佸伐鍏枫€佸喅瀹?|
| `usage` | 杈撳叆/杈撳嚭 token銆佹垚鏈?|
| `done` | 鍋滄鍘熷洜锛屾伆濂戒竴娆?|
| `error` | 娑堟伅锛岀粓姝?|


## 鐞嗚В瀹炵幇

### 璁捐鐞嗗康

- **鍙畾涔夎瘝姹?*锛氫换浣曞紩鎿庝笓灞炲瓧娈甸兘涓嶈繘鍏ョ紳锛屾柊澧炲紩鎿庝笉闇€瑕佹敼鍔ㄥ叾浠栧紩鎿庣杩囩殑濂戠害銆?- **鍏堟牎楠屽悗鍚姩**锛氬嚒鏄兘浠庡０鏄庢爣蹇楀垽鏂殑鎷掔粷锛岄兘鍙戠敓鍦ㄨЕ纰板紩鎿庝箣鍓嶃€?- **绮剧‘韬唤娉ㄩ攢**锛歞isposer 鍙Щ闄ゅ畠娉ㄥ唽鐨勯偅涓?Provider锛屼笉浼氳鍒犲鐢ㄥ悓鍚嶇殑鏇夸唬鑰呫€?- **浼氳瘽褰掕皟鐢ㄦ柟鎵€鏈?*锛氭敞閿€ Provider 涓嶅仠姝㈠凡鍚姩鐨勪細璇濓紝鐢辨寔鏈夋柟鑷閲婃斁銆?
### 婧愮爜鍦板浘

| 鏂囦欢 | 鑱岃矗 |
|---|---|
| [`src/types.ts`](src/types.ts) | `HarnessProvider`銆乣HarnessSession`銆佷簨浠躲€佸惎鍔ㄨ姹?|
| [`src/registry.ts`](src/registry.ts) | 娉ㄥ唽銆佹煡鎵俱€佸鏃忓垎缁勩€佹牎楠屽悗鍚姩 |
| [`src/error.ts`](src/error.ts) | `HarnessError` 涓庨敊璇爜 |
| [`src/index.ts`](src/index.ts) | 闂ㄩ潰瀵煎嚭涓?`ctx.harnesses` 澹版槑 |


## 妯″瀷浣撻獙

鏈寘涓嶇粍瑁呮彁绀鸿瘝銆佷笉鍚戞ā鍨嬪彂閫佷换浣曞唴瀹广€傚畠鍙妸宸茬粡鏋勯€犲ソ鐨勮姹備氦缁欏紩鎿庯紝骞舵妸寮曟搸杩斿洖鐨勫唴瀹规爣鍑嗗寲锛屽洜姝や笉鏀瑰彉 token 鏁般€佺紦瀛樻垨涓婁笅鏂囩粍瑁呫€?

## 宸茬煡闄愬埗涓庡欢鏈熷伐浣?
- **涓嶆娴嬪紩鎿庡彲鐢ㄦ€?*锛氭敞鍐屽彧琛ㄧず寮曟搸瀛樺湪锛屼笉琛ㄧず浜岃繘鍒跺凡瀹夎鎴栫鐐瑰彲杈撅紱閭ｇ敱 `harness-probe` 涓庡悇 Provider 璐熻矗銆?- **涓嶅仛鎸佷箙鍖?*锛氱粦瀹氬叧绯讳笌鍒囨崲鍘嗗彶灞炰簬浼氳瘽灞傦紝鏈敞鍐岃〃鏄繘绋嬪唴鐨勩€?- **涓嶆毚闇茶繙绋嬫帴鍙?*锛氭湰缂濆彧鍦ㄥ悓杩涚▼鍐呬娇鐢紱杩滅▼璁块棶闇€瑕佺嫭绔嬬殑 Service Definition 涓庨厤濂楄闂帶鍒躲€?
