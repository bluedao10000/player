# World Style Profile · P2A 草案

**Profile 决定空间长什么样，不决定空间怎样组织或故事如何发生。** 同一 Village 的学校可以是出檐坡顶木构，也可以是叠层平顶石构；两版仍是同一地点、在同一态可见、回同一段正文。反过来，Village 和 Palace 都可使用低饱和木石风格，不因此共享地点树。Profile、材质、环境和镜头都标 `CREATIVE`；它们不证明原作地貌、形象或天气，不替代 Asset Kit 的素材授权或作品衍生许可。[空间原型和样本](archetypes-and-compatibility.md) · [现行木叶美术原型](world-art-direction.md)

## Asset Kit 制作清单（P2A 提案）

每份套件清单采用封闭对象 `{id,schemaVersion,assets[]}`，初版清单 `schemaVersion="1.0.0"`。每项含 `assetId`、现有原件描述 `{format,path,sha256,bytes,dependencies,lodSwitchMeters}`、`modelKeys[]`、`origin`、`license` 和 `rightsRef`（仅限制作留档）。模型键须与原件实际键一致，依赖指清单内已钉住的对象，许可检查包括目标用途。P2A 的原件继续使用 `folio-primitives/1`，清单锁原始字节摘要并参与装配指纹。装配输出只包含所选对象的依赖闭包，发布端将内部凭证留在审批记录。

## Style Profile 最小制作字段（P2A 提案）

| 字段 | 约束与解算结果 |
| --- | --- |
| `schemaVersion: "1.0.0"`、`id`、`label`、`classification: "CREATIVE"` | 字段契约版本与配置身份分开；制作记录按 `{id,schemaVersion,sha256}` 锁定不可变配置字节。修改约束或外观须用新摘要，不热替换同一发布包。 |
| `buildings[] = {slotId,assetId,kitKey,maxSizeMeters:[x,y,z]}` | 可选建筑覆盖表，每槽至多一条；每行指定有权使用的实际模型和模型本地轴向最大尺寸（正的米数，应用地点缩放后比较两级 LOD 的全模型包围盒）。已有地点的锚点、朝向和缩放不因替换被移动。没有覆盖则沿用输入模型。越界、不在套件清单、槽未绑定或近远档不合规，装配失败。P2A 以审定模型表达屋顶、墙体等几何，不引入造型 DSL。 |
| `materialColors` | 可空；仍是 `assetId → materialKey → sRGB #RRGGBB`，只覆盖同名材质，缺项沿用素材。建筑要局部换色，应选带相应独立材质键的模型；不可假定共享材质只影响建筑。P2A 不调着色器、法线贴图或 PBR 参数。 |
| `environments` | `null` 表示不覆盖通用环境；否则必须含 `default`、`indoor`、`outdoor` 三键，每项为 `{backgroundColor,ambientColor,fogEndMeters}` 或 `null`，`default` 必须有值。色值为 sRGB，雾距为正的米数或 `null`（无雾）。`indoor/outdoor` 空则使用默认；没有地点环境标签也用默认。不表达昼夜、降雨、反射、碰撞或故事内时间。 |
| `camera` | `null` 表示不覆盖通用镜头；否则是一条全局约束 `{verticalFovDeg,downTiltDeg,minDistanceMeters,maxDistanceMeters}`，视场角在 `(0,180)`、俯角在 `[0,90)`、距离满足 `0 < min ≤ max`。`overview/place/story` 的目标仍来自已验证的地点/事件；各适配器按视口和包围盒取景，并服从约束。若无法取景，不篡改热点或站位，保留目录入口。首期无逐房间自由镜头规则、专用轨道或作品回调。 |

上表为封闭制作对象；未列的键或未知版本不进入装配。装配器将建筑选择解算为 `locations[].{assetId,kitKey}`（允许跨套件选择），验证包内材质色键，并将材质覆盖、有效环境参数和相机约束写进已解算蓝图；运行时不读取 `slotId` 或重新选 Kit。一个已解算包仅选一份 Profile。两种风格出两份包，不承诺读者现场换装或混搭。没有真正替换模型几何时只能称「配色变体」，不能把材质、灯光、相机或不同的模型键本身当作几何变化。[解算字段与兼容性](world-blueprint-spec.md#7-p2a-最小契约提案) · [未来验收](archetypes-and-compatibility.md#p2a-未来验收)
