说明：各条规则及表行中的 `{#...}` 仅为规则标识（供翻译遵循与校验引用），严禁写入 `<translation>` 译文输出。

# GB/T 1.1-2020
- {#gbt11-1} “遵守”和“符合”：行为主体遵循规则、约定或流程（`comply with` / `observe` / `follow`）译为“遵守”；硬件实现、指令编码或系统状态满足规范要求（`conform to` / `satisfy` / `meet`）译为“符合”，二者不得混用。
- {#gbt11-2} 由整体展开说明其包含的部件或字段（`consist of` / `be composed of`）译为“由……组成”；由若干要素组合形成整体或状态（`constitute` / `form` / `make up`）译为“构成”，二者不得混用。
- {#gbt11-3} 通过硬件计数器或物理试验获取量值（`measure`）译为“测量”或“测定”；通过架构规则推导、地址计算或配置界定得出结果（`determine`）译为“确定”，勿误译为“测定”。
- {#gbt11-4} 多项条件同时满足（`and`）用“和”、“与”、“及”或“以及”；满足其一即可（`or`）用“或”；`and/or` 译为“A、B 或二者”；`neither A nor B` 译为“既不……也不……”，不得混淆逻辑关系或否定范围。
- {#gbt11-5} 表达数值比较时避免使用易生边界歧义的“以上”、“以下”：`>` → 大于；`>=` 或 `at least` → 大于或等于（或“至少”）；`<` → 小于；`<=` 或 `at most` → 小于或等于（或“至多”）；原样保留 `{ge}`、`{le}` 属性宏。
- {#gbt11-6} 原文无弹性修饰词（如 `appropriately`、`sufficiently`）时，不得在译文中凭空添加“妥善”、“适当”、“足够”、“尽量”、“左右”等模糊词语。
- {#gbt11-7} 强制要求 `shall` 以及 RISC-V 规范中表软硬件合规义务的小写 `must` 统一译为“应”；负面禁止 `shall not` 与合规 `must not` 译为“不应”（刚性禁令可用“不得”）；`[#norm:<id>]#...#` 紧邻汉字时须改用双井号 `[#norm:<id>]##...##`。
- {#gbt11-8} 推荐条款 `should` 译为“宜”，不推荐 `should not` 译为“不宜”，不得擅自升级为“应”、“不应”或改用口语“应该”、“最好”，亦不得降格为“可”。
- {#gbt11-9} 权限许可与可选特性 `may` 译为“可”，严禁误译为表推测的“可能”；免除义务 `need not` 译为“不必”或“无须”，严禁误译为禁止性的“不应”或“不得”。
- {#gbt11-10} 软硬件客观能力 `can` / `be able to` 译为“能 / 不能”；客观条件下的可能性或偶发现象 `might` / `possible` 译为“可能 / 不可能”，严禁将 `might` 误译为“可”。
- {#gbt11-11} 普通规范条款不得滥用“必须”、“应当”、“应该”、“务必”、“严禁”、“禁止”替代标准能愿动词“应”、“不应”、“宜”、“不宜”、“可”、“不必”。
- {#gbt11-12} 英文以一般现在时客观陈述架构事实、指令语义或编码定义（无情态助动词，含 `[#norm:...]` 内的纯陈述句）时，译文保持陈述句，严禁凭空增译“应”或“不应”；操作步骤指示句保持祈使句。
- {#gbt11-13} 英文被动语态条款（如 `Bits 31:20 are ignored by hardware`、`shall be raised`）应转化为自然的汉语主动句、“由……”句或受事主语句（如“硬件忽略位 31:20”、“应触发……”），避免生硬套用“被……所……”。
- {#gbt11-14} 章节标题与卷册标题须简练、末尾不加标点且不得用书名号《》包裹整个标题；`heading` 单元不含前导 `=`，译文严禁添加 `= ` 或 `== `。
- {#gbt11-15} 原样保留 AsciiDoc `*`、`**`、`.`、`..`、`-`、`term::` 列项标记及缩进，严禁改写为 `a)`、`1)` 或 `——`；引导语末尾用“：”，短语型列项之间末尾用“；”、末项用“。”（原文无标点的极简词组列表不加句末标点）。
- {#gbt11-16} 原样保留 `<<anchor>>` 与 `<<anchor,显示文本>>` 中逗号前的 `anchor` 标识符；强制合规依据（`in accordance with` / `as specified in`）译为“按……的规定”，资料性查阅指引（`see` / `refer to`）译为“见……”或“参见……”。
- {#gbt11-17} 原样保留 `image::...[]` 宏与块属性；块标题 `.图题`（保留行首半角 `.` 且后不加空格）末尾不加句号“。”。
- {#gbt11-18} 原样保留表格 `|===`、`[cols=...]` 及跨行跨列格式符（`2+|`、`.2+|`、`^|`、`h|`）；`.表题`、表头及短语或数值单元格末尾不加句号“。”，完整句子单元格末尾加“。”。
- {#gbt11-19} 正文注、图注、表注、示例及正文条文脚注仅作资料性解释，严禁引入原文所无的“应”、“不应”、“宜”、“不宜”；唯表脚注允许包含规范要求（其中的 `shall`、`should`、`may` 须忠实译为“应”、“宜”、“可”）；原样保留英文大写 `NOTE:`、`TIP:`、`IMPORTANT:`、`WARNING:`、`CAUTION:`、`[NOTE]`、`====` 及 `footnote:[...]` / `footnoteref:[...]`，严禁译为 `注：`。
- {#gbt11-20} 逐字符原样保留 `stem:[...]` 与 `latexmath:[...]` 数学公式宏内部内容；独立公式后引出符号释义的 `where` 译为“式中：”（行内简短说明译为“其中：”）。
- {#gbt11-21} 小数点统一使用半角圆点 `.`（如 `0.5`，严禁省略前导零写作 `.5`）；所有定量数值、位宽、索引与地址偏移保持阿拉伯数字，不改写为汉字数字。
- {#gbt11-22} 带单位或百分号的数值范围须双端写全单位（如写作 `10%～20%`、`(65 ± 2)%`，勿写 `10～20%`）；AsciiDoc 正文表示范围严禁使用半角 `~`（成对 `~...~` 会触发下标解析），应使用全角 `～`、“至”或 `-`（硬件位域如 `[31:0]`、`bits 5-0` 原样保留）。

# GB/T 1.2-2020
- {#gbt12-1} 译文在技术内容、合规判定边界与逻辑结构上须与上游规范保持精确等同，严禁擅自增删前提条件、改变要求强度或遗漏边界例外。
- {#gbt12-2} 等效要求句型 `is to`、`are to`、`is required to`、`has to`、`only ... is permitted`、`it is necessary` 统一译为“应”；否定句型 `is not allowed`、`is not permitted`、`is not acceptable`、`is not permissible` 统一译为“不应”或“不得”。
- {#gbt12-3} 等效推荐句型 `it is recommended that`、`ought to` 译为“宜”，其否定形式译为“不宜”。
- {#gbt12-4} 等效允许句型 `is permitted`、`is allowed`、`is permissible` 译为“可”；等效免责句型 `it is not required that`、`no ... is required` 译为“不必”或“无须”。
- {#gbt12-5} 等效能力句型 `be capable of` 译为“能”（否定译为“不能”）；等效可能性句型 `it is possible to`、`there is a possibility of` 译为“可能”（否定译为“不可能”）。
- {#gbt12-6} 逐 `<unit>` 保持上游规范原有的段落、无编号过渡段（悬置段）、列项与图表结构，仅在单元内部作符合现代汉语语法的语序转换，严禁跨 `<unit>` 合并、拆分或挪移内容。
- {#gbt12-7} 保持架构参数（如 `XLEN`、`VLEN`）、数值字面量（`0x...`、`0b...`）及自定义宏 `insn:`、`csr:`、`ext:`、`extlink:`、`insnlink:`、`qty:` 守恒（旧 `inst:` 归一为 `insn:`，严禁给宏外加反引号；`qty:NUM[UNIT]` 内标准单位符号原样保留，`bits` / `bytes` 译为“位 / 字节”或保留原词）。
- {#gbt12-8} 正文中引用的外部标准（如 `IEEE 754-2008`、`IEEE 754-2019`、`FIPS 186-4`）必须原样保留原始标准代号与年份版本，不得删改或替换。

# ISO/IEC Directives, Part 2:2021+AMD1:2026
- {#isodir2-1} 当非导则体英文原句用 `may` 描述纯客观偶发现象而非权限许可（如 `an imprecise trap may be observed`）时，依认知语境译为“可能”。
- {#isodir2-2} 英文 `may not` 须依上下文消歧：表达客观上“未必如此”（如 `bits may not be identical`）译为“可能不”或“未必”；表达规范上禁止（如 `software may not write reserved values`）译为“不应”或“不得”。
- {#isodir2-3} 物理规律、数学必然性或外部法定约束中的 `must` 译为“必须”（如“页大小必须是 2 的幂”）。
- {#isodir2-4} `if` → 若 / 如果；`when` / `whenever` → 当……时 / 每当……时；`where` → 在……处 / 在……情况下；充要条件 `if and only if`（`iff`）必须译为“当且仅当”，不得弱化为“如果”。
- {#isodir2-5} `unless` → 除非……（须核对主句否定极性，防止双重否定反转原意）；`except` / `other than` → 除……外 / 但……除外；`otherwise` → 否则。
- {#isodir2-6} 英文单数泛指主语（如 `An implementation shall...`、`A hart may...`）应译为自然泛指主语（“实现应……”、“硬件线程可……”），勿生硬译为“一个实现应……”。
- {#isodir2-7} 原文含第一、二人称代词（`I`、`we`、`you`）时宜转化为客观无人称句或泛指主语句；长句重组时若代词（`it`、`this`、`that`、`its`）存在多先行词歧义，须还原为具体所指名词（如“该指令”、“此寄存器”）。
- {#isodir2-8} `requester` / `responder` → 请求方 / 响应方；`controller` / `target` → 控制器 / 目标端；`primary` / `secondary` → 主 / 次；`allowlist` / `denylist` → 允许列表 / 拒绝列表。
- {#isodir2-9} 原文区分基础架构条款与特定扩展或配置集附加条款的适用前提时，译文须准确保留该适用范围限定。
- {#isodir2-10} 原样保留原文标量数学变量斜体 `_x_`（紧邻汉字时必须改用双下划线 `__x__`）以及寄存器、指令与字段名的反引号代码体。
- {#isodir2-11} AsciiDoc 曲引号 `` "`...`" `` 与 `` '`...`' `` 须译为中文引号“……”与‘……’并去除内部反引号，严禁写成 `“`...`”`。

# IETF BCP 14 (RFC 2119 + RFC 8174)
- {#bcp14-1} 仅当 `MUST`、`MUST NOT`、`REQUIRED`、`SHALL`、`SHALL NOT`、`SHOULD`、`SHOULD NOT`、`RECOMMENDED`、`NOT RECOMMENDED`、`MAY`、`OPTIONAL` 以全大写出现时才具有 `BCP 14` 强制规范语义；同形小写词按常规规范语境翻译。
- {#bcp14-2} 全大写 `MUST`、`REQUIRED`、`SHALL` 译为“应”（作表语 `is REQUIRED` 译为“为必需的”或“应具备”）；全大写 `MUST NOT`、`SHALL NOT` 译为“不应”或“不得”，严禁弱化为“宜”、“不宜”或误译为“可能不”。
- {#bcp14-3} 全大写 `SHOULD`、`RECOMMENDED` 译为“宜”；全大写 `SHOULD NOT`、`NOT RECOMMENDED` 译为“不宜”或“不推荐”，严禁升级为“应”、“不应”、“必须”或降格为“可”。
- {#bcp14-4} 全大写 `MAY` 译为“可”（勿译为“可能”）；全大写 `OPTIONAL` 译为“可选”或“可选的”，并完整保留关于可选特性实现方与未实现方互操作性的约束。
- {#bcp14-5} 原文阐明偏离 `BCP 14` 要求可能引发安全漏洞、侧信道风险或未定义行为的警示须完整准确译出。
- {#bcp14-6} 当原文以元语言指称关键词（如 `"tabulate the SHALL statements"`）或引用 `BCP 14` 声明套话时，必须保留全大写英文原词（如译为`汇总“SHALL”语句`或`应（MUST）`），不得吞没英文关键词。

# GB/T 10112-2019 (ISO 704:2022)
- {#gbt10112-1} 术语翻译以概念在指令集架构体系中的本质特征与技术理据为准，严禁脱离专业语境按日常词义硬译或望文生义直译。
- {#gbt10112-2} 同一概念体系中的上下位概念与同根派生复合词须保持词根一致、构词简练高能产（如由“页”统一派生“页表”、“页表项”、“页表遍历”、“页错误”）。
- {#gbt10112-3} 已有规范中文定名的普通技术概念须译为中文，正文中不得无故残留未译的裸英文普通名词。
- {#gbt10112-4} 内涵定义遵循“上位属概念 + 区别特征”结构，外延定义完整保留全部枚举项；定义内容须与被定义概念外延对等可替换，独立术语条目的释文开头不重复被定义术语本身。
- {#gbt10112-5} 定义译文严禁同语反复循环解释，严禁漏译限定条件或擅自添加额外限制；仅当源概念本身为否定概念时采用否定式定义且严禁反转否定极性；原样保留原文 AsciiDoc `术语:: 释文` 定义列表格式与定义词斜体 `_..._`（紧邻汉字时改用 `__...__`）。

# GB/T 15237-2025 (ISO 1087:2019)
- {#gbt15237-1} 统一采用“优先术语”（固定复合词简称如“缓存行”除外），不得与“允许术语”（如“转换后备缓冲器”的简称“快表”）随意交替混用；已被取代的拒用与淘汰旧译（如“主管模式”、“自陷”、“例外”）一律禁用。
- {#gbt15237-2} 架构专名与形式化硬件符号——包括 `RISC-V`、基础指令集与扩展及配置集代号（如 `RV32I`、`RV64I`、`M`、`A`、`F`、`D`、`Q`、`C`、`B`、`V`、`H`、`G`、`Zicsr`、`Sv39`、`RVA23`）、架构寄存器名（`x0`～`x31`、`f0`～`f31`、`v0`～`v31`、`pc`）、CSR 及字段与模式规约符（如 `mstatus`、`mhartid`、`satp.MODE`、`WPRI`、`WLRL`、`WARL`、`WIRI`、`TOR`、`NA4`、`NAPOT`）、指令助记符（如 `ADD`、`CSRRS`、`FENCE.I`）以及原文中的硬件信号名与子图标号——必须原样保留英文拼写、大小写与反引号。
- {#gbt15237-3} 首字母缩略语、混成词与跨领域借用词须固定对应计算机架构领域定名，严禁按其他学科或日常词义跨界误展。
- {#gbt15237-4} 同形多义词须按语境严格消歧：硬件信号与中断线 `assert` / `deassert` 译为“置有效 / 置无效”（勿译为软件“断言”），软件逻辑校验 `assertion` 译为“断言”；硬件部件名词 `register` 译为“寄存器”，动作动词 `register`（如登记保留集）译为“登记”。

# CY/T 119-2015
- {#cyt119-1} 首选全国科学技术名词审定委员会审定名词与现行标准术语；不同权威来源定名不一致时，严格按“`GLOSSARY.md` 项目覆写 > 《计算机科学技术名词（第三版）》> `GB/T 5271`”优先级择定唯一译名，淘汰早期旧译；多学科同名词按计算机与集成电路领域选定（如用“向量”而非物理学“矢量”）。
- {#cyt119-2} 尚未审定的架构新词应采用芯片行业公认的单义译名，不得生造晦涩词；实行“一概念一确定术语”，同一概念在当前可见上下文（本章已译上下文、参考译文 `<reference_translation>` 及当前批次各 `<unit>` 之间）中的正文、标题、表格、图注与注释译名须严格一致。
- {#cyt119-3} 技术规范正文严禁使用通俗俗称、淘汰曾称及港台地区异译（禁用“快取”、“暂存器”、“管线”、“巨集”、“位元”）。
- {#cyt119-4} 含可省成分的规范词采用固定留省规则：单用 `cache` 译为“高速缓存”，复合词统一简作“缓存行”、“缓存块”、“缓存一致性”、“缓存命中”、“缓存缺失”；数据宽度与寄存器位统一用“位”（如 `32 位`），“比特流”等固定搭配用“比特”。
- {#cyt119-5} 当英文原句写作“英文全称 (缩略语)”时对应译为“中文译名（缩略语）”；当原句仅写缩略语（如 `CPU`、`I/O`、`RAM`、`ROM`、`FIFO`、`NaN`、`TLB`、`CSR`）而未展开全称时直接保留该缩略语，不自行添加括注。
- {#cyt119-6} 汇总表或定义列表的主词条须采用规范优先名词；不得生造易生歧义的中文简称，并主动规避“失序执行”、“转移预测”等不推荐的“又称”。
- {#cyt119-7} 含外文人名或专名的复合术语采用公认译法（如 `Boolean function` → 布尔函数；`Harvard architecture` → 哈佛结构（哈佛架构）；`Galois field` → 伽罗瓦域）。
- {#cyt119-8} 字母、数字与汉字组合词（如 `M 模式`、`64 位`、`I 型指令`）保持准确大小写；严格区分大写字节符号 `B` 与小写位符号 `b`，原样保留二进制词头 `KiB`、`MiB`、`GiB`、`TiB`、`PiB`。

# 全国科学技术名词审定委员会《计算机科学技术名词（第三版）》
| 编号 | English | 标准中文 |
|---|---|---|
| {#cnctst-1} | computer architecture / instruction set architecture (ISA) | 计算机体系结构（计算机架构）/ 指令集体系结构（指令集架构） |
| {#cnctst-2} | microarchitecture | 微体系结构（微架构） |
| {#cnctst-3} | processor / core | 处理器 / 核（处理器核） |
| {#cnctst-4} | multicore / manycore | 多核 / 众核 |
| {#cnctst-5} | coprocessor / accelerator | 协处理器 / 加速器 |
| {#cnctst-6} | implementation (hardware) | 实现 |
| {#cnctst-7} | instruction / instruction set | 指令 / 指令集（指令系统） |
| {#cnctst-8} | opcode / operand | 操作码 / 操作数 |
| {#cnctst-9} | immediate | 立即数 |
| {#cnctst-10} | mnemonic / pseudoinstruction | 助记符 / 伪指令 |
| {#cnctst-11} | no-op / NOP | 空操作 |
| {#cnctst-12} | instruction encoding / instruction format | 指令编码 / 指令格式 |
| {#cnctst-13} | instruction word | 指令字 |
| {#cnctst-14} | fixed-length / variable-length instruction | 定长指令 / 变长指令 |
| {#cnctst-15} | privileged instruction / illegal instruction | 特权指令 / 非法指令 |
| {#cnctst-16} | deprecated / reserved | 已弃用 / 保留 |
| {#cnctst-17} | register file | 寄存器堆（勿直译为“寄存器文件”） |
| {#cnctst-18} | general-purpose register (GPR) | 通用寄存器 |
| {#cnctst-19} | program counter / link register | 程序计数器 / 链接寄存器 |
| {#cnctst-20} | stack pointer (SP) / frame pointer (FP) | 栈指针 / 帧指针 |
| {#cnctst-21} | status bit / flag bit | 状态位 / 标志位 |
| {#cnctst-22} | hardwired | 硬连线 |
| {#cnctst-23} | read-only / write-only | 只读 / 只写 |
| {#cnctst-24} | read-write | 可读写 |
| {#cnctst-25} | enable / disable | 使能 / 禁用 |
| {#cnctst-26} | set / clear (a bit) | 置位 / 清零 |
| {#cnctst-27} | immediate addressing / register-indirect addressing | 立即寻址 / 寄存器间接寻址 |
| {#cnctst-28} | base addressing / displacement addressing | 基址寻址 / 偏移寻址 |
| {#cnctst-29} | indexed addressing / PC-relative addressing | 变址寻址 / PC 相对寻址 |
| {#cnctst-30} | byte-addressed / effective address | 按字节寻址 / 有效地址 |
| {#cnctst-31} | naturally aligned / misaligned | 自然对齐 / 非对齐 |
| {#cnctst-32} | endianness | 字节序 |
| {#cnctst-33} | little-endian / big-endian | 小端序（小端）/ 大端序（大端） |
| {#cnctst-34} | aliasing | 地址别名（别名） |
| {#cnctst-35} | pipeline | 流水线 |
| {#cnctst-36} | instruction fetch / decode | 取指 / 译码 |
| {#cnctst-37} | issue / dispatch | 发射 / 分派 |
| {#cnctst-38} | execute / memory access | 执行 / 访存 |
| {#cnctst-39} | commit | 提交 |
| {#cnctst-40} | retire / instruction retirement | 退休 / 指令退休（勿混用“退役”，且勿与提交混同） |
| {#cnctst-41} | in-order / out-of-order execution | 按序执行 / 乱序执行 |
| {#cnctst-42} | superscalar / instruction-level parallelism (ILP) | 超标量 / 指令级并行 |
| {#cnctst-43} | speculative execution | 推测执行（勿译为“投机执行”） |
| {#cnctst-44} | branch prediction | 分支预测 |
| {#cnctst-45} | branch target buffer (BTB) / branch history table (BHT) | 分支目标缓冲器 / 分支历史表 |
| {#cnctst-46} | return address stack (RAS) | 返回地址栈 |
| {#cnctst-47} | structural hazard / control hazard | 结构冒险 / 控制冒险 |
| {#cnctst-48} | data hazard (RAW, WAR, WAW) | 数据冒险（写后读、读后写、写后写相关） |
| {#cnctst-49} | stall / bubble | 停顿 / 气泡 |
| {#cnctst-50} | forwarding / bypassing | 前递 / 旁路 |
| {#cnctst-51} | register renaming / reservation station | 寄存器重命名 / 保留站 |
| {#cnctst-52} | reorder buffer (ROB) | 重排序缓冲器 |
| {#cnctst-53} | cache | 高速缓存 |
| {#cnctst-54} | cache line / cache block | 缓存行 / 缓存块 |
| {#cnctst-55} | tag / set index | 标记 / 组索引 |
| {#cnctst-56} | cache hit / cache miss | 缓存命中 / 缓存缺失 |
| {#cnctst-57} | direct-mapped / fully associative | 直接映射 / 全相联 |
| {#cnctst-58} | set-associative (N-way) | 组相联（N 路） |
| {#cnctst-59} | write-through / write-back | 直写 / 写回（缓存策略与流水线阶段均译“写回”） |
| {#cnctst-60} | write-allocate / no-write-allocate | 写分配 / 非写分配 |
| {#cnctst-61} | least recently used (LRU) / replacement policy | 最近最少使用 / 替换策略 |
| {#cnctst-62} | invalidate / flush (cache) | 使无效（失效）/ 冲刷 |
| {#cnctst-63} | prefetch | 预取 |
| {#cnctst-64} | cache coherence | 缓存一致性 |
| {#cnctst-65} | snooping / directory protocol | 窥探 / 目录协议 |
| {#cnctst-66} | virtual memory / memory management unit (MMU) | 虚拟内存（虚拟存储器）/ 内存管理单元 |
| {#cnctst-67} | virtual address / physical address | 虚拟地址 / 物理地址 |
| {#cnctst-68} | guest-physical address | 客户机物理地址 |
| {#cnctst-69} | address translation / two-stage address translation | 地址转换 / 两阶段地址转换 |
| {#cnctst-70} | segmentation / paging | 分段 / 分页 |
| {#cnctst-71} | page / page frame | 页 / 页帧（页框） |
| {#cnctst-72} | superpage / huge page | 超级页（超页）/ 大页 |
| {#cnctst-73} | page table / multilevel page table | 页表 / 多级页表 |
| {#cnctst-74} | page-table entry (PTE) | 页表项（勿混用“页表条目”） |
| {#cnctst-75} | valid bit / dirty bit | 有效位 / 脏位（修改位） |
| {#cnctst-76} | page-table walk / page-table walker | 页表遍历 / 页表遍历器 |
| {#cnctst-77} | translation lookaside buffer (TLB) | 转换后备缓冲器 |
| {#cnctst-78} | ASID / VMID | 地址空间标识符 / 虚拟机标识符 |
| {#cnctst-79} | page fault | 页错误（硬件异常语境勿混用“缺页”或“页面故障”） |
| {#cnctst-80} | privilege level | 特权级 |
| {#cnctst-81} | user mode / supervisor mode | 用户模式（用户态）/ 监管模式（管态） |
| {#cnctst-82} | kernel mode / debug mode | 内核模式（内核态）/ 调试模式 |
| {#cnctst-83} | hypervisor | 虚拟机监控器（虚拟机监视器） |
| {#cnctst-84} | host / guest | 宿主机 / 客户机 |
| {#cnctst-85} | trap | 陷阱（作动词译“陷入”） |
| {#cnctst-86} | precise trap / imprecise trap | 精确陷阱 / 非精确陷阱 |
| {#cnctst-87} | trap handler / interrupt handler | 陷阱处理程序 / 中断处理程序 |
| {#cnctst-88} | context switch | 上下文切换 |
| {#cnctst-89} | exception / interrupt | 异常 / 中断 |
| {#cnctst-90} | synchronous / asynchronous exception | 同步异常 / 异步异常 |
| {#cnctst-91} | vectored interrupt / non-maskable interrupt (NMI) | 向量中断 / 不可屏蔽中断 |
| {#cnctst-92} | timer interrupt / external interrupt | 定时器中断 / 外部中断 |
| {#cnctst-93} | performance counter | 性能计数器 |
| {#cnctst-94} | memory consistency model / sequential consistency | 内存一致性模型 / 顺序一致性 |
| {#cnctst-95} | weak / relaxed memory model | 弱内存模型 / 宽松内存模型 |
| {#cnctst-96} | program order | 程序顺序 |
| {#cnctst-97} | ordered / unordered | 有序 / 无序 |
| {#cnctst-98} | acquire / release | 获取 / 释放 |
| {#cnctst-99} | memory barrier | 内存屏障 |
| {#cnctst-100} | load / store | 加载 / 存储 |
| {#cnctst-101} | atomic operation / atomically | 原子操作 / 原子地 |
| {#cnctst-102} | read-modify-write (RMW) / compare-and-swap (CAS) | 读-改-写 / 比较并交换 |
| {#cnctst-103} | mutex / spinlock | 互斥锁（互斥量）/ 自旋锁 |
| {#cnctst-104} | deadlock / livelock | 死锁 / 活锁 |
| {#cnctst-105} | lock-free / wait-free | 无锁 / 无等待 |
| {#cnctst-106} | idempotent / non-idempotent | 幂等 / 非幂等 |
| {#cnctst-107} | side effect | 副作用 |
| {#cnctst-108} | memory-mapped I/O (MMIO) / port-mapped I/O | 内存映射输入输出 / 端口映射输入输出 |
| {#cnctst-109} | direct memory access (DMA) | 直接内存访问（直接存储器访问） |
| {#cnctst-110} | latch / flip-flop | 锁存器 / 触发器 |
| {#cnctst-111} | cold reset / warm reset | 冷复位 / 热复位 |
| {#cnctst-112} | power-on reset (POR) | 上电复位 |
| {#cnctst-113} | boundary scan / test access port (TAP) | 边界扫描 / 测试访问端口 |
| {#cnctst-114} | memory protection / access control | 内存保护（存储保护）/ 访问控制 |
| {#cnctst-115} | trusted execution environment (TEE) | 可信执行环境 |
| {#cnctst-116} | side-channel attack | 侧信道攻击（旁路攻击） |
| {#cnctst-117} | control-flow integrity (CFI) | 控制流完整性 |
| {#cnctst-118} | random number / pseudorandom number | 随机数 / 伪随机数 |
| {#cnctst-119} | hash function / cryptographic hash | 杂凑函数（哈希函数）/ 密码杂凑 |
| {#cnctst-120} | block cipher / stream cipher | 分组密码 / 序列密码（流密码，勿将分组密码译为“块密码”） |
| {#cnctst-121} | round function / round key | 轮函数 / 轮密钥 |
| {#cnctst-122} | S-box (substitution box) | S 盒（代换盒） |
| {#cnctst-123} | application binary interface (ABI) | 应用程序二进制接口 |
| {#cnctst-124} | relocation / position-independent code (PIC) | 重定位 / 位置无关代码 |
| {#cnctst-125} | calling convention / stack frame | 调用约定 / 栈帧 |
| {#cnctst-126} | caller-saved / callee-saved register | 调用者保存寄存器 / 被调用者保存寄存器 |
| {#cnctst-127} | reentrant | 可重入 |
| {#cnctst-128} | fixed-point / floating-point number | 定点数 / 浮点数 |
| {#cnctst-129} | exponent / bias | 阶码（指数）/ 偏置 |
| {#cnctst-130} | significand (mantissa) | 有效数（尾数） |
| {#cnctst-131} | normal / subnormal number | 规格化数 / 非规格化数（次正规数） |
| {#cnctst-132} | gradual underflow | 渐进下溢 |
| {#cnctst-133} | quiet NaN / signaling NaN | 静默 NaN / 信号 NaN |
| {#cnctst-134} | canonical / non-canonical | 规范 / 非规范（勿与 subnormal“非规格化/次正规”混淆） |
| {#cnctst-135} | payload | 有效载荷（载荷） |
| {#cnctst-136} | fused multiply-add (FMA) | 融合乘加 |
| {#cnctst-137} | saturating arithmetic | 饱和运算 |
| {#cnctst-138} | SIMD (single instruction, multiple data) | 单指令多数据流 |
| {#cnctst-139} | vector processor / vector register | 向量处理器 / 向量寄存器 |
| {#cnctst-140} | strip-mining | 条带挖掘 |
| {#cnctst-141} | mask | 掩码（屏蔽码） |
| {#cnctst-142} | gather / scatter | 收集 / 分散 |
| {#cnctst-143} | reduction | 归约 |

# GB/T 5271 (ISO/IEC 2382:2015)
| 编号 | English | 标准中文 |
|---|---|---|
| {#gbt5271-1} | bit / byte | 位（比特）/ 字节 |
| {#gbt5271-2} | octet / nibble | 八位位组 / 半字节 |
| {#gbt5271-3} | halfword / word | 半字（16 位）/ 字（32 位） |
| {#gbt5271-4} | doubleword / quadword | 双字（64 位）/ 四字（128 位） |
| {#gbt5271-5} | field / bit field | 字段 / 位域 |
| {#gbt5271-6} | table / entry | 表 / 表项 |
| {#gbt5271-7} | stack / queue | 栈（勿冗译为“堆栈”）/ 队列 |
| {#gbt5271-8} | radix (base) | 基数 |
| {#gbt5271-9} | binary / hexadecimal | 二进制 / 十六进制 |
| {#gbt5271-10} | most significant bit (MSB) / least significant bit (LSB) | 最高有效位 / 最低有效位 |
| {#gbt5271-11} | high-order / low-order bits | 高位 / 低位 |
| {#gbt5271-12} | leading zero | 前导零 |
| {#gbt5271-13} | signed integer / unsigned integer | 有符号整数 / 无符号整数 |
| {#gbt5271-14} | sign-magnitude | 原码 |
| {#gbt5271-15} | ones' complement / two's complement | 反码 / 补码 |
| {#gbt5271-16} | biased representation | 移码（偏置码） |
| {#gbt5271-17} | quotient / remainder | 商 / 余数 |
| {#gbt5271-18} | modulo | 模运算（取模） |
| {#gbt5271-19} | carry / borrow | 进位 / 借位 |
| {#gbt5271-20} | overflow / underflow | 上溢 / 下溢 |
| {#gbt5271-21} | division by zero | 除零 |
| {#gbt5271-22} | rounding / truncation | 舍入 / 截断（向零截断） |
| {#gbt5271-23} | round up / round down | 向上舍入 / 向下舍入（IEEE 浮点最近舍入勿笼统译为“四舍五入”） |
| {#gbt5271-24} | Hamming weight (population count) / Hamming distance | 汉明重量（置位计数）/ 汉明距离 |
| {#gbt5271-25} | parity bit / error-correcting code (ECC) | 奇偶校验位 / 纠错码 |
| {#gbt5271-26} | bitwise AND / bitwise OR | 按位与 / 按位或 |
| {#gbt5271-27} | bitwise XOR / bitwise NOT | 按位异或 / 按位取反（按位非） |
| {#gbt5271-28} | NAND / NOR | 与非 / 或非 |
| {#gbt5271-29} | XNOR (equivalence) | 同或（异或非、等价） |
| {#gbt5271-30} | sign-extension / zero-extension | 符号扩展 / 零扩展（勿混用“符号位扩展”） |
| {#gbt5271-31} | logical shift / arithmetic shift | 逻辑移位 / 算术移位（如算术右移） |
| {#gbt5271-32} | cyclic shift (circular shift, rotate) | 循环移位（如循环左移、循环右移） |
| {#gbt5271-33} | arithmetic and logic unit (ALU) / control unit (CU) | 算术逻辑单元 / 控制单元 |
| {#gbt5271-34} | instruction register (IR) | 指令寄存器 |
| {#gbt5271-35} | status register / control register | 状态寄存器 / 控制寄存器 |
| {#gbt5271-36} | base register / index register | 基址寄存器 / 变址寄存器 |
| {#gbt5271-37} | firmware | 固件 |
| {#gbt5271-38} | instruction cycle / clock cycle | 指令周期 / 时钟周期 |
| {#gbt5271-39} | conditional branch / unconditional branch | 条件分支（条件跳转）/ 无条件分支（无条件跳转） |
| {#gbt5271-40} | halt / reset | 停机 / 复位 |
| {#gbt5271-41} | breakpoint / single-step | 断点 / 单步执行 |
| {#gbt5271-42} | dump / trace | 转储 / 跟踪 |
