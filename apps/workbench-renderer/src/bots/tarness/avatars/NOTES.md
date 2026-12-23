# Tarness Bot 头像（LOGO 表情风格）

所有头像统一走「LOGO 表情」这一种风格：圆角方形纯色瓦片 + 扁平几何图形，表情和 T 字 LOGO 一样——两条半眯的一字横眼（中间断开）+ 两道向右倾斜的平行短杠小嘴。

## 文件

| 文件 | 名称 | 来源 |
| --- | --- | --- |
| `tarness-orange.png` | 品牌橙（默认） | 官方 `LOGO(背景橙).png`，`build_avatars.py` 生成，镂空补白 |
| `tarness-ink.png` | 曜石黑 | 官方 `LOGO(背景黑).png`，`build_avatars.py` 生成，镂空补白 |
| `tarness-cat.png` | 小猫 | AI 生成（见下），`build_animals.py` 压平底色 + 切圆角 |
| `tarness-shiba.png` | 柴犬 | 同上（底色 = 品牌橙 `#E89A57`） |
| `tarness-panda.png` | 熊猫 | 同上 |
| `tarness-penguin.png` | 企鹅 | 同上 |
| `tarness-rabbit.png` | 兔子 | 同上 |
| `tarness-frog.png` | 青蛙 | 同上 |

`mascot` 字段记为 `tarness:<name>`（如 `tarness:cat`），后端 `bot-service.ts` 用 `/^tarness:[a-z0-9-]{1,24}$/` 校验。旧 Bot 里保存的 Orca 吉祥物编号（如 `S2`）仍能渲染，但新建/编辑时只提供这套 Tarness 头像。

## 重跑

```powershell
# 官方 LOGO 瓦片
python build_avatars.py "H:\唐博科技-视频图片\Tarness" "."

# 小动物瓦片（<raw> 目录里放 cat/shiba/panda/penguin/rabbit/frog.png 原始 1536×1536 生成图）
python build_animals.py "<raw>" "."
```

`build_animals.py` 做的事：缩到 768px → 从四角洪泛把略带噪点的生成底色压成精确瓦片色（阈值 30）→ 套 22.5% 圆角遮罩 → 缩到 256×256。

## 小动物 AI 生成提示词（Seedream）

统一描述：极简扁平矢量风格的小动物头像图标，正面居中，只画头部，圆润的几何色块平涂，占画面约 78%；背景均匀纯色铺满整个正方形，没有渐变/纹理/边框；表情固定为两条水平短粗横杠、中间断开的半眯一字眼 + 眼睛下方偏左两道向右倾斜的平行短粗斜杠小嘴；没有描边、阴影、文字、水印。

| 动物 | 底色 | 头部与特征 |
| --- | --- | --- |
| 小猫 | `#F5C45A` 暖黄 | 纯白猫头 + 三角耳，深棕五官 |
| 柴犬 | `#E89A57` 品牌橙 | 奶白狗头 + 橙色立耳/额头，深棕五官 |
| 熊猫 | `#A8D8B9` 薄荷绿 | 白脸 + 黑圆耳 + 黑眼斑（眼斑里白色横杠眼），黑色小嘴 |
| 企鹅 | `#7EC4E8` 冰蓝 | 黑头 + 白脸颊，白色横杠眼，橙色双斜杠喙 |
| 兔子 | `#F3B7C6` 柔粉 | 白兔头 + 长竖耳（粉色耳内），深棕五官 |
| 青蛙 | `#DCEFD0` 浅草绿 | 中绿 `#7BC47F` 蛙头 + 头顶眼泡，深绿五官 |