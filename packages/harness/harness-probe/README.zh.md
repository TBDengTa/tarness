---
description: "绔偣鑳藉姏鎺㈡祴锛氭祴閲忔ā鍨嬪垪琛ㄣ€佹祦寮忋€佸伐鍏疯皟鐢ㄤ笌 Responses API 鏀寔鎯呭喌锛岄伩鍏嶆妸妯″瀷璺敱鍒版棤娉曢┍鍔ㄥ畠鐨勫紩鎿庛€?
kind: "package-reference"
---

# @tarness/dsh-harness-probe

[English](README.md) | 涓枃

## 姒傝堪

涓浆绔欎笌鑷缓绔偣寰€寰€鍙疄鐜颁緵搴斿晢鍗忚鐨勪竴閮ㄥ垎銆傛湰鍖呭湪閫夊畾寮曟搸涔嬪墠锛屽厛娴嬮噺绔偣瀹為檯鎻愪緵鍝簺鑳藉姏锛氭ā鍨嬪垪琛ㄣ€丆hat Completions銆佹祦寮忋€佸伐鍏疯皟鐢ㄣ€丷esponses API銆?
鎺㈡祴閲囧彇淇濆畧鍒ゅ畾锛氬彧鏈?2xx 鎵嶇畻鏀寔锛?04/405 鍒ゅ畾涓轰笉瀛樺湪锛屽叾浣欑姸鎬佽涓烘湭鐭ュ苟鎸変笉鏀寔澶勭悊銆俙recommendHarnesses()` 鎶婃祴閲忕粨鏋滄崲绠楁垚鏈夊簭鐨勫€欓€夊紩鎿庯紝鍥犳娌℃湁 Responses 鏀寔鐨勪腑杞珯姘歌繙涓嶄細琚杩?Codex 寮曟搸銆?
## 鐩綍

- [浣跨敤鏈寘](#use-this-package)
- [鐞嗚В瀹炵幇](#understand-the-implementation)
- [妯″瀷浣撻獙](#model-experience)
- [宸茬煡闄愬埗涓庡欢鏈熷伐浣淽(#known-limitations-and-deferred-work)


## 浣跨敤鏈寘

```ts
import { probeEndpoint } from '@tarness/dsh-harness-probe'

const result = await probeEndpoint({
  baseUrl: 'https://relay.example.com/v1',
  apiKey: process.env.RELAY_API_KEY,
  model: 'kimi-k2',
})

result.capabilities
// { models: true, chat: true, stream: true, tools: true, responses: false }
result.recommended
// ['kimi', 'minimax', 'opencode', 'native']
result.diagnostics
// ['/responses: 404 (absent)']
```

| 鑳藉姏 | 鎺㈡祴鏂瑰紡 | 鍚箟 |
|---|---|---|
| `models` | `GET /models` | 鍙垪妯″瀷 |
| `chat` | `POST /chat/completions` | 鍙仛瀵硅瘽琛ュ叏 |
| `stream` | 鍝嶅簲 content type | 杩斿洖浜嬩欢娴?|
| `tools` | 甯?`tools` 鐨?chat 璇锋眰 | 鎺ュ彈宸ュ叿璋冪敤 |
| `responses` | `POST /responses` | 鍏煎 Codex 鐨?Responses API |

### 鎺ㄨ崘椤哄簭

| 娴嬮噺缁撴灉 | 鍊欓€夊紩鎿?|
|---|---|
| tools + responses | `codex`銆乣kimi`銆乣minimax`銆乣opencode`銆乣native` |
| 浠?tools | `kimi`銆乣minimax`銆乣opencode`銆乣native` |
| 浠?chat | `native` |
| 鏃?chat | 鏃?|


## 鐞嗚В瀹炵幇

### 璁捐鐞嗗康

- **淇濆畧鍒ゅ畾**锛?00 鎴?422 璁颁负鏈煡鑰屼笉鏄敮鎸併€傚畞鍙皯鎶ワ紝涔熶笉鎶婃ā鍨嬮€佽繘涓€涓◢鍚庢墠澶辫触鐨勫紩鎿庛€?- **浼犺緭鍙敞鍏?*锛歚deps.fetch` 璁╂祴璇曚笌瀹夸富鏇挎崲浼犺緭灞傦紝涓嶅繀鏀瑰叏灞€銆?- **鎴愭湰鍙帶**锛氭瘡涓姹傞檺鍒?`max_tokens: 16` 骞跺甫瓒呮椂锛屾帰娴嬩笉浼氬彉鎴愪粯璐硅ˉ鍏ㄣ€?
### 婧愮爜鍦板浘

| 鏂囦欢 | 鑱岃矗 |
|---|---|
| [`src/types.ts`](src/types.ts) | `ProbeTarget`銆乣ProbeCapabilities`銆乣ProbeDeps` |
| [`src/probe.ts`](src/probe.ts) | 璇锋眰鏋勯€犮€佺粨鏋滃垎绫讳笌寮曟搸鎺ㄨ崘 |
| [`src/index.ts`](src/index.ts) | 闂ㄩ潰瀵煎嚭 |


## 妯″瀷浣撻獙

鎺㈡祴鍙戦€佸浐瀹氱殑 16 token 鑳藉姏璇锋眰銆傝繖浜涘唴瀹逛笉杩涘叆浼氳瘽銆佷笉杩涘叆浠讳綍寮曟搸涓婁笅鏂囥€佷笉褰卞搷 KV Cache锛氱粨鏋滃彧鏄紩鎿庨€夋嫨鐢ㄧ殑鍏冩暟鎹€?

## 宸茬煡闄愬埗涓庡欢鏈熷伐浣?
- **娌℃湁 Anthropic 鍘熺敓鎺㈡祴**锛氬綋鍓嶆帰娴嬭蛋 OpenAI 鎺ュ彛闈紝鍙敮鎸?Anthropic 鍗忚鐨勭綉鍏充細琚垽涓烘棤瀵硅瘽鑳藉姏锛岄渶鍚庣画琛ヤ笓鐢ㄦ帰娴嬨€?- **娌℃湁缂撳瓨**锛氭瘡娆¤皟鐢ㄩ兘閲嶆柊娴嬮噺锛涢渶瑕佺ǔ瀹氱粨鏋滅殑璋冪敤鏂硅嚜琛岀紦瀛樸€?- **涓嶆娴嬫€濈淮閾炬牸寮?*锛氭槸鍚﹁繑鍥?`reasoning_content` 灏氭湭娴嬮噺锛宍compat.thinkingFormat` 浠嶉渶鎵嬪姩閰嶇疆銆?
