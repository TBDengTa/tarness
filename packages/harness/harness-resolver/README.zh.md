---
description: "闈㈠悜鐢ㄦ埛涓庣淮鎶よ€呯殑妯″瀷鍒板紩鎿庤В鏋愬簱璇存槑锛岀敤浜庡０鏄庢ā鍨嬪綊灞炪€佽В鏋愪細璇濆簲浣跨敤鐨?harness锛屼互鍙婅鍒掑垏鎹㈡椂鏈恒€?
kind: "package-reference"
---

# @tarness/dsh-harness-resolver

[English](README.md) | 涓枃

## 姒傝堪

鏈寘鍥炵瓟涓€涓棶棰橈細**鐢ㄦ埛閫変簡杩欎釜妯″瀷锛屽簲璇ョ敱鍝釜寮曟搸锛坔arness锛夋潵璺戯紵**

Tarness 鐨勪細璇濆彲浠ョ粦瀹氫笉鍚岀殑 agent loop锛氬師鐢?loop銆丄CP 椹卞姩鐨勫閮?CLI锛圞imi銆丮iniMax銆丱penCode 绛夛級锛屾垨 Codex app-server 杩欑被浜у搧鍗忚銆傜敤鎴峰彧閫夋嫨妯″瀷锛宍resolveHarness()` 渚濇嵁妯″瀷鐩綍銆佸墠缂€瑙勫垯鍜屼細璇濊鐩栦笁灞傞『搴忕粰鍑哄綊灞烇紱`planHarnessSwitch()` 鍐嶆妸褰掑睘鍙樺寲缈昏瘧鎴愬垏鎹㈣鍒掆€斺€斿悓瀹舵棌鍙崲妯″瀷鍙傛暟锛岃法瀹舵棌绛夊埌杞杈圭晫骞跺仛鎽樿浜ゆ帴銆?
鏈寘鏄函鍑芥暟搴擄細涓嶈鍐欐枃浠躲€佷笉鍙戣捣缃戠粶璇锋眰銆佷笉渚濊禆 Cordis 涓婁笅鏂囷紝鍥犳鍙互鎸傚湪姣忎竴姝ョ殑妯″瀷閫夋嫨涓婅瘎浼般€?
## 鐩綍

- [浣跨敤鏈寘](#use-this-package)
- [鐞嗚В瀹炵幇](#understand-the-implementation)
- [妯″瀷浣撻獙](#model-experience)
- [宸茬煡闄愬埗涓庡欢鏈熷伐浣淽(#known-limitations-and-deferred-work)


## 浣跨敤鏈寘

### 澹版槑妯″瀷褰掑睘

```ts
import { resolveHarness } from '@tarness/dsh-harness-resolver'

const catalog = [
  { provider: 'moonshot', model: 'kimi-k2', harness: 'kimi' },
  { provider: 'relay', model: 'gpt-5-codex', harness: 'codex', aliases: ['codex'] },
]

resolveHarness({ provider: 'moonshot', model: 'kimi-k2' }, { catalog })
// { harness: 'kimi', reason: 'catalog' }
```

瑙ｆ瀽椤哄簭锛?
| 浼樺厛绾?| 鏉ユ簮 | 璇存槑 |
|---|---|---|
| 1 | `sessionHarness` | 浼氳瘽绾ф墜鍔ㄨ鐩栵紝鎺掗殰涓庢紨绀虹敤 |
| 2 | `catalog` | 妯″瀷鐩綍澹版槑鐨勫綊灞烇紝鏀寔鍒悕 |
| 3 | `rules` | 鎸?provider 鎴栨ā鍨嬪悕鍓嶇紑鍖归厤 |
| 4 | `fallback` | 榛樿 `native`锛屼繚璇佹案杩滄湁寮曟搸鍙敤 |

### 瑙勫垝鍒囨崲

```ts
import { planHarnessSwitch } from '@tarness/dsh-harness-resolver'

planHarnessSwitch({ current: 'native', next: 'kimi', familyOf })
// { mode: 'handoff', at: 'turn-end', from: 'native', to: 'kimi' }
```

| 鎯呭舰 | mode | 鐢熸晥鏃舵満 |
|---|---|---|
| 棣栨缁戝畾 | `none` | 绔嬪嵆 |
| 寮曟搸涓嶅彉 | `none` | 绔嬪嵆 |
| 鍚屽鏃忔崲妯″瀷 | `param-only` | 涓嬩竴姝?|
| 璺ㄥ鏃忔崲妯″瀷 | `handoff` | 杞缁撴潫 |

`familyOf` 鐢辫皟鐢ㄦ柟鎻愪緵锛氬悓涓€涓?family 鐨勫紩鎿庡叡浜伐鍏疯瘝姹囦笌鍘嗗彶鏍煎紡锛屾崲妯″瀷鍙渶鏀瑰弬鏁帮紱璺?family 蹇呴』浜ゆ帴鎽樿銆?

## 鐞嗚В瀹炵幇

### 璁捐鐞嗗康

- **绾嚱鏁?*锛氳В鏋愪笉浜х敓鍓綔鐢紝璋冪敤鏂瑰彲浠ュ湪姣忎竴姝ラ噸鏂拌瘎浼帮紝鐢ㄨ繑鍥炲€间笌褰撳墠缁戝畾姣旇緝鍗冲彲鍙戠幇鍙樺寲銆?- **褰掑睘鐢辨ā鍨嬭嚜宸卞０鏄?*锛氭柊澧?Provider 鏃跺湪鑷繁鐨勬彃浠堕噷澹版槑 harness锛岃В鏋愬櫒涓嶉渶瑕佹敼浠ｇ爜銆?- **鍒囨崲涓嶆槸閲嶇粦**锛氳В鏋愮粨鏋滃拰鍒囨崲璁″垝鍒嗗紑锛宺unning turn 姘歌繙涓嶄細琚垏鏂€?
### 婧愮爜鍦板浘

| 鏂囦欢 | 鑱岃矗 |
|---|---|
| [`src/types.ts`](src/types.ts) | 璇嶆眹琛細`HarnessDescriptor`銆乣ModelHarnessEntry`銆乣ResolveRequest` |
| [`src/resolver.ts`](src/resolver.ts) | 涓夊眰瑙ｆ瀽涓?`DEFAULT_HARNESS` |
| [`src/switch.ts`](src/switch.ts) | 鍒囨崲妯″紡涓庤竟鐣屽垽瀹?|
| [`src/index.ts`](src/index.ts) | 闂ㄩ潰瀵煎嚭 |


## 妯″瀷浣撻獙

鏈寘涓嶅弬涓庢ā鍨嬭姹傜粍瑁咃紝涓嶅悜妯″瀷鍙戦€佷换浣曞唴瀹癸紝涔熶笉鏀瑰彉涓婁笅鏂囨垨 KV Cache銆傚畠鍙喅瀹氳姹傜敱鍝釜寮曟搸鎵胯浇銆?

## 宸茬煡闄愬埗涓庡欢鏈熷伐浣?
- **涓嶆娴嬪紩鎿庡彲鐢ㄦ€?*锛氳В鏋愬彧鍥炵瓟"搴旇鐢ㄨ皝"锛屽紩鎿庢槸鍚﹀畨瑁呫€佺鐐规槸鍚︽敮鎸佸崗璁敱 `harness-probe` 璐熻矗銆?- **涓嶆寔鏈変細璇濈姸鎬?*锛氱粦瀹氫笌鍒囨崲璁板綍鐢?session 淇濆瓨锛屾湰鍖呭彧杩斿洖鍐崇瓥銆?- **鍒悕涓嶅仛妯＄硦鍖归厤**锛歚aliases` 蹇呴』绮剧‘鍛戒腑锛岄伩鍏嶆妸 `gpt-5-codex-mini` 璇垽鎴?`gpt-5-codex`銆?
