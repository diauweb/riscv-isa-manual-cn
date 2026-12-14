说明：各条规则及表行中的 `{#...}` 仅为规则标识（供翻译遵循与校验引用），严禁写入 `<translation>` 译文输出。

# GB/T 1.1-2020
- {#gbt11-1} “遵守”和“符合”：行为主体遵循规则、约定或流程（`comply with` / `observe` / `follow`）译为“遵守”；硬件实现、指令编码或系统状态满足规范要求（`conform to` / `satisfy` / `meet`）译为“符合”，二者不得混用。
- {#gbt11-2} 由整体展开说明其包含的部件或字段（`consist of` / `be composed of`）译为“由……组成”；由若干要素组合形成整体或状态（`constitute` / `form` / `make up`）译为“构成”，二者不得混用。
- {#gbt11-3} 通过硬件计数器或物理试验获取量值（`measure`）译为“测量”或“测定”；通过架构规则推导、地址计算或配置界定得出结果（`determine`）译为“确定”，勿误译为“测定”。
- {#gbt11-4} 多项条件同时满足（`and`）用“和”、“与”、“及”或“以及”；满足其一即可（`or`）用“或”；`and/or` 译为“A、B 或二者”；`neither A nor B` 译为“既不……也不……”，不得混淆逻辑关系或否定范围。
- {#gbt11-5} 表达数值比较时避免使用易生边界歧义的“以上”、“以下”：`>` → 大于；`>=` 或 `at least` → 大于或等于（或“至少”）；`<` → 小于；`<=` 或 `at most` → 小于或等于（或“至多”）；原样保留 `{ge}`、`{le}` 属性宏。
- {#gbt11-6} 原文无弹性修饰词（如 `appropriately`、`sufficiently`）时，不得凭空添加“妥善”、“适当”、“足够”、“尽量”、“左右”等改变合规边界的模糊词（为使汉语语法通顺而作的词性转换或范畴词补充除外）。
- {#gbt11-7} 强制要求 `shall`、表软硬件合规义务的小写 `must` 及等效句型（`is to`、`is required to`、`has to`、`only ... is permitted`）统一译为“应”；负面禁止 `shall not`、合规 `must not` 及 `is not allowed / permitted` 译为“不应”或“不得”（刚性禁令用“不得”）。
- {#gbt11-8} 规范推荐条款中的 `should`、`it is recommended that`、`ought to` 译为“宜”，否定译为“不宜”；非条款性质的设计动机评注、章节导言及资料性注中的说理性小写 `should` 自然译为“应当 / 需 / 通常 / 建议”，不得生硬套用“宜”，亦不得升级为强制要求词“应”。
- {#gbt11-9} 权限许可与可选特性 `may`、`is permitted / allowed` 译为“可”（若非导则体原句用 `may` 描述纯客观偶发现象如 `an imprecise trap may be observed`，译为“可能”）；免除义务 `need not`、`is not required` 译为“不必”或“无须”，严禁误译为“不应/不得”。
- {#gbt11-10} 软硬件客观能力 `can` / `be able to` / `be capable of` 译为“能 / 不能”；客观可能性或偶发现象 `might` / `possible` / `it is possible to` 译为“可能 / 不可能”，严禁将 `might` 误译为“可”。
- {#gbt11-11} 普通规范条款不得滥用“必须”、“应当”、“应该”、“务必”、“严禁”替代标准能愿动词“应”、“不应”、“不得”、“宜”、“不宜”、“可”、“不必”。
- {#gbt11-12} 英文以一般现在时客观陈述架构事实、指令语义或编码定义（无情态助动词，含 `[#norm:...]` 内的纯陈述句）时，译文保持陈述句，严禁凭空增译“应”或“不应”；操作步骤指示句保持祈使句。
- {#gbt11-13} 英文被动语态应转化为自然的汉语主动句、“由……”句或受事主语句（如 `are ignored by hardware` → “硬件忽略……”，`a trap is taken` → “触发陷阱 / 发生陷入”），严禁生硬套用“被……所……”、“被允许”、“被要求”、“被强制”、“被禁止”、“被推荐”、“被期望”或“陷阱被接受”。
- {#gbt11-14} 章节与卷册标题须简练、末尾不加标点且不得用书名号《》包裹整个标题；`heading` 单元严禁添加前导 `= ` 或 `== `。
- {#gbt11-15} 原样保留 AsciiDoc `*`、`**`、`.`、`..`、`-`、`term::` 列项标记及缩进，严禁改写为 `a)`、`1)` 或 `——`；引导语末尾用“：”，短语型列项之间用“；”、末项用“。”（原文无标点的极简词组列表不加句末标点）。
- {#gbt11-16} 原样保留 `<<anchor>>` 与 `<<anchor,显示文本>>` 中逗号前的 `anchor` 标识符；合规依据（`in accordance with` / `as specified in`）译为“按……的规定”或“依……规定”，查阅指引（`see` / `refer to`）译为“见……”或“参见……”。
- {#gbt11-17} 原样保留 `image::...[]` 宏与块属性；块标题 `.图题`（保留行首半角 `.` 且后不加空格）末尾不加句号“。”。
- {#gbt11-18} 原样保留表格 `|===`、`[cols=...]` 及跨行跨列格式符（`2+|`、`.2+|`、`^|`、`h|`）；`.表题`、表头及短语或数值单元格末尾不加句号“。”，完整句子单元格末尾加“。”。
- {#gbt11-19} 正文注（`NOTE`）、提示（`TIP`）、图注、表注及示例仅作资料性解释（内嵌 `[#norm:...]` 或全大写 `BCP 14` 除外），严禁在其中使用规范推荐词“宜”或“不宜”，亦不得引入原文所无的“应 / 不应”（唯表脚注允许含规范要求）；必须原样保留英文全大写 `NOTE:`、`TIP:`、`IMPORTANT:`、`WARNING:`、`CAUTION:`、`[NOTE]`、`====` 及 `footnote:[...]` / `footnoteref:[...]`，严禁译为 `注：/警告：` 或擅自将行内 `NOTE:` 改为块结构。
- {#gbt11-20} 逐字符原样保留 `stem:[...]` 与 `latexmath:[...]` 数学公式宏内部内容；独立公式后引出符号释义的 `where` 译为“式中：”（行内简短说明译为“其中：”）。
- {#gbt11-21} 小数点统一使用半角圆点 `.`（如 `0.5`，严禁省略前导零写作 `.5`）；所有定量数值、位宽、索引与地址偏移保持阿拉伯数字。
- {#gbt11-22} 带单位或百分号的数值范围须双端写全单位（如 `10%～20%`、`(65 ± 2)%`）；AsciiDoc 正文表示范围严禁使用半角 `~`，应使用全角 `～`、“至”或 `-`（硬件位域如 `[31:0]`、`bits 5-0` 原样保留）。

# GB/T 1.2-2020
- {#gbt12-1} 译文在技术内容、适用范围限定（基础架构 vs 特定扩展/配置集）、合规判定边界与逻辑结构上须与上游规范精确等同，严禁擅自增删前提条件、改变要求强度或遗漏边界例外。
- {#gbt12-6} 逐 `<unit>` 保持上游规范原有的段落、悬置段、列项与图表结构，仅在单元内部作符合现代汉语语法的语序重组与分句拆解，严禁跨 `<unit>` 合并、拆分或挪移内容。
- {#gbt12-7} 保持架构参数（如 `XLEN`、`VLEN`）、数值字面量（`0x...`、`0b...`）及自定义宏 `insn:`、`csr:`、`ext:`、`extlink:`、`insnlink:`、`qty:` 守恒（旧 `inst:` 归一为 `insn:`，严禁给宏外加反引号；`qty:NUM[UNIT]` 内标准单位符号原样保留，`bits` / `bytes` 译为“位 / 字节”或保留原词）。
- {#gbt12-8} 正文中引用的外部标准（如 `IEEE 754-2008`、`IEEE 754-2019`、`FIPS 186-4`）必须原样保留原始标准代号与年份版本。

# ISO/IEC Directives, Part 2:2021+AMD1:2026
- {#isodir2-2} 英文 `may not` 须依上下文消歧：表达客观上“未必如此”（如 `bits may not be identical`）译为“可能不”或“未必”；表达规范上禁止（如 `software may not write reserved values`）译为“不应”或“不得”。
- {#isodir2-3} 物理规律、数学必然性或外部法定约束中的 `must` 译为“必须”（如“页大小必须是 2 的幂”）。
- {#isodir2-4} 条件与时间从句优先按汉语习惯用简短的“若……”、“……时”或短分句顺译，避免用超长“当……时”包裹复杂从句；充要条件 `if and only if`（`iff`）必须译为“当且仅当”。
- {#isodir2-5} `unless` → 除非……（须核对主句否定极性，防止双重否定反转原意）；`except` / `other than` → 除……外 / 但……除外；`otherwise` → 否则。
- {#isodir2-6} 英文单数泛指主语（如 `An implementation shall...`、`A hart may...`）应译为自然泛指主语（“实现应……”、“硬件线程可……”），勿生硬译为“一个实现……”、“一个硬件线程……”。
- {#isodir2-7} 长句重组时若代词（`it`、`this`、`that`、`its`）存在多先行词歧义，须还原为具体所指名词（如“该指令”、“此寄存器”）；说明性段落中的 `we` 可依语境自然保留“我们”或转为无人称主语句。
- {#isodir2-8} `requester` / `responder` → 请求方 / 响应方；`controller` / `target` → 控制器 / 目标端；`primary` / `secondary` → 主 / 次；`allowlist` / `denylist` → 允许列表 / 拒绝列表。
- {#isodir2-10} 原样保留标量数学变量斜体 `_x_` 及规范锚点 `[#id]` / `[[id]]`；当 `_..._`、`*...*` 或 `[#id]#...#` 紧邻汉字无空格时，必须改用无受限双定界符 `__...__`、`**...**`、`[#id]##...##`（且开闭井号数量须严格配对）。
- {#isodir2-11} AsciiDoc 曲引号 `` "`...`" `` 与 `` '`...`' `` 须译为中文引号“……”与‘……’并去除内部反引号，严禁写成 `“`...`”`。

# IETF BCP 14 (RFC 2119 + RFC 8174)
- {#bcp14-1} 仅当 `MUST`、`MUST NOT`、`REQUIRED`、`SHALL`、`SHALL NOT`、`SHOULD`、`SHOULD NOT`、`RECOMMENDED`、`NOT RECOMMENDED`、`MAY`、`OPTIONAL` 以全大写出现时才具 `BCP 14` 强制规范语义（按 `#gbt11-7`～`#gbt11-9` 对应译为“应”、“不应/不得”、“宜”、“不宜/不推荐”、“可”、“可选”）；同形小写词按所处语域常规翻译。
- {#bcp14-6} 当原文以元语言指称关键词（如 `"tabulate the SHALL statements"`）或引用 `BCP 14` 声明套话时，必须保留全大写英文原词（如`汇总“SHALL”语句`或`应（MUST）`）。

# GB/T 10112-2019 (ISO 704:2022)
- {#gbt10112-1} 术语与缩略语翻译以概念在计算机与指令集架构体系中的本质特征为准，严禁脱离专业语境按日常或其他学科词义硬译（如用“向量”而非“矢量”）。
- {#gbt10112-2} 同一概念体系中的上下位概念与同根派生词须保持词根一致（如由“页”统一派生“页表”、“页表项”、“页表遍历”、“页错误”）；已有规范中文定名的普通技术名词不得无故残留裸英文。
- {#gbt10112-4} 内涵定义遵循“上位属概念 + 区别特征”结构，独立术语条目的释文开头不重复被定义术语本身；原样保留 `术语:: 释文` 定义列表格式，严禁漏译限定条件或反转否定极性。

# GB/T 15237-2025 (ISO 1087:2019)
- {#gbt15237-1} 统一采用优先术语（固定复合词简称如“缓存行”除外），不得与简称（如“转换后备缓冲器”的简称“快表”）随意交替混用，严禁混用淘汰旧译、通俗俗称及港台地区异译：一律禁用“主管模式”、“自陷”、“例外”（指代硬件 exception 时）、“快取”、“暂存器”、“管线”、“巨集”、“位元”（“32 位元素”、“加法单位元”除外）、“位元组”、“堆栈”（指代 stack 时）、“投机执行”、“寄存器文件”、“页表条目”、“页面故障”、“缺页异常”、“指令退役”、“失序执行”、“转移预测”。
- {#gbt15237-2} 架构专名与形式化硬件符号——包括 `RISC-V`、指令集与扩展/配置集代号（如 `RV32I`、`Zicsr`、`Sv39`、`RVA23`）、架构寄存器名（`x0`～`x31`、`f0`～`f31`、`v0`～`v31`、`pc`）、CSR 及字段与模式规约符（如 `mstatus`、`satp.MODE`、`WPRI`、`WLRL`、`WARL`、`WIRI`、`TOR`、`NA4`、`NAPOT`）、指令助记符（如 `ADD`、`FENCE.I`）及硬件信号名——必须原样保留英文拼写、大小写与反引号。
- {#gbt15237-4} 同形多义词严格消歧：硬件信号与中断线 `assert` / `deassert` 译为“置有效 / 置无效”（勿译为“断言”），软件校验 `assertion` 译为“断言”；名词 `register` 译为“寄存器”，动词 `register`（如登记保留集）译为“登记”；指令级软件用宽指令或陷阱模拟缺失操作 `emulate / emulation` 译为“模拟”（区分电路级 `simulation`“仿真”）。

# CY/T 119-2015
- {#cyt119-1} 术语优先级严格遵循“`GLOSSARY.md` 项目覆写 > 《计算机科学技术名词（第三版）》> `GB/T 5271`”；同一概念在当前可见上下文中的正文、标题、图表与注释译名须严格一致。
- {#cyt119-4} 含可省成分的规范词采用固定留省规则：单用 `cache` 译为“高速缓存”，复合词统一简作“缓存行”、“缓存块”、“缓存一致性”、“缓存命中”、“缓存缺失”；数据宽度与寄存器位统一用“位”（如 `32 位`），“比特流”等固定搭配用“比特”。
- {#cyt119-5} 原句写作“英文全称 (缩略语)”时译为“中文译名（缩略语）”；原句仅写缩略语（如 `CPU`、`I/O`、`RAM`、`ROM`、`FIFO`、`NaN`、`TLB`、`CSR`）时直接保留缩略语，不自行加注。
- {#cyt119-7} 含外文人名或专名的复合术语采用公认译法（如 `Boolean function` → 布尔函数；`Harvard architecture` → 哈佛结构；`Galois field` → 伽罗瓦域）。
- {#cyt119-8} 字母、数字与汉字组合词（如 `M 模式`、`64 位`、`I 型指令`）保持准确大小写；严格区分字节 `B` 与位 `b`，原样保留 `KiB`、`MiB`、`GiB`、`TiB`、`PiB`。

# 行文习惯补丁（去机翻规则）
- {#style-1} 禁用句首欧化“`XX地，`”外挂副词：`Implicitly,`、`Similarly,`、`In particular,`、`Alternatively,`、`Specifically,`、`Conversely,`、`Equivalently,`、`Intuitively,` 须译为自然汉语衔接词（如“这意味着默认情况下，”、“同样，”、“具体而言，”、“或者，”、“反之，”），严禁在句首或分句首写出“隐式地，”、“显式地，”、“类似地，”、“特别地，”、“具体地，”、“替代地，”、“相反地，”、“等效地，”、“直观地，”、“本质地，”、“概念地，”、“形式地，”。
- {#style-2} 消除抽象名词化、欧化介词框与死译搭配：将动作或状态名词还原为动词小句（如 `encodes the presence of X` 译“编码是否存在 X”，禁译“编码 X 的存在情况”；`in their uses of X` 译“使用 X 时”，禁译“在其对 X 的使用中”）；`Register x0 is hardwired with all bits equal to 0` 译“寄存器 `x0` 的所有位均硬连线为 0”（禁译“硬连线为所有位……”）；`two's complement signed binary integer` 译“补码有符号二进制整数”（禁重言“二进制补码……二进制”）；`invalidated ... as appropriate` 译“按需使无效”（禁套公文词“酌情使无效”）。
- {#style-3} 拆解左分支多层定语：遇到多层后置介词短语或定语从句时，按时间或逻辑先后拆为短分句顺译，避免在单个修饰链内连续堆叠多层结构助词“的”。
- {#style-4} 特权主体与模式名主谓对齐：当原文以 `the supervisor`（不含 `mode`）指代监管级软件/内核并充当动作主语（如 `view`、`execute`、`modify`、`write`）时，须译为“监管级软件 / 监管代码”，严禁主谓失调译为“监管模式查看……”、“监管模式……执行代码”。
- {#style-5} 严禁在中文全角标点（`、` `，` `。` `；` `：` `！` `？`）后残留英文折行或句间半角空格（包括全角句号与无受限宏 `[#norm:...]##` 之间不留半角空格；但 AsciiDoc 行尾硬换行 ` +`、表格分隔符 ` |` 及裸 URL 如 `https://...` 前必须保留的语法空格除外）。

# 全国科学技术名词审定委员会《计算机科学技术名词（第三版）》（关键消歧项）
| 编号 | English | 标准中文 |
|---|---|---|
| {#cnctst-1} | computer architecture / instruction set architecture (ISA) | 计算机体系结构（计算机架构）/ 指令集体系结构（指令集架构） |
| {#cnctst-6} | implementation (hardware) | 实现 |
| {#cnctst-9} | immediate / mnemonic / pseudoinstruction | 立即数 / 助记符 / 伪指令 |
| {#cnctst-17} | register file | 寄存器堆（勿直译为“寄存器文件”） |
| {#cnctst-22} | hardwired | 硬连线 |
| {#cnctst-25} | enable / disable / set / clear (a bit) | 使能 / 禁用 / 置位 / 清零 |
| {#cnctst-28} | base / displacement / indexed / PC-relative addressing | 基址寻址 / 偏移寻址 / 变址寻址 / PC 相对寻址 |
| {#cnctst-31} | naturally aligned / misaligned | 自然对齐 / 非对齐 |
| {#cnctst-33} | endianness / little-endian / big-endian | 字节序 / 小端序（小端）/ 大端序（大端） |
| {#cnctst-34} | aliasing | 地址别名（别名） |
| {#cnctst-35} | pipeline / instruction fetch / decode / execute / memory access | 流水线 / 取指 / 译码 / 执行 / 访存 |
| {#cnctst-37} | issue / dispatch / commit | 发射 / 分派 / 提交 |
| {#cnctst-40} | retire / instruction retirement | 退休 / 指令退休（勿混用“退役”，且勿与提交混同） |
| {#cnctst-41} | in-order / out-of-order / speculative execution | 按序执行 / 乱序执行 / 推测执行（勿译为“投机执行”） |
| {#cnctst-44} | branch prediction / branch target buffer (BTB) / return address stack (RAS) | 分支预测（勿译“转移预测”）/ 分支目标缓冲器 / 返回地址栈 |
| {#cnctst-47} | structural / control / data hazard (RAW, WAR, WAW) | 结构冒险 / 控制冒险 / 数据冒险（写后读、读后写、写后写相关） |
| {#cnctst-50} | stall / bubble / forwarding / bypassing | 停顿 / 气泡 / 前递 / 旁路 |
| {#cnctst-51} | register renaming / reservation station / reorder buffer | 寄存器重命名 / 保留站 / 重排序缓冲器 |
| {#cnctst-57} | direct-mapped / fully associative / set-associative (N-way) | 直接映射 / 全相联 / 组相联（N 路） |
| {#cnctst-59} | write-through / write-back | 直写 / 写回（缓存策略与流水线阶段均译“写回”） |
| {#cnctst-60} | write-allocate / no-write-allocate | 写分配 / 非写分配 |
| {#cnctst-62} | invalidate / flush (cache) / snooping | 使无效（失效）/ 冲刷 / 窥探 |
| {#cnctst-68} | guest-physical address / two-stage address translation | 客户机物理地址 / 两阶段地址转换 |
| {#cnctst-71} | page frame / superpage / huge page | 页帧（页框）/ 超级页（超页）/ 大页 |
| {#cnctst-74} | page-table entry (PTE) / page-table walker | 页表项（勿混用“页表条目”）/ 页表遍历器 |
| {#cnctst-75} | valid bit / dirty bit / ASID / VMID | 有效位 / 脏位（修改位）/ 地址空间标识符 / 虚拟机标识符 |
| {#cnctst-77} | translation lookaside buffer (TLB) | 转换后备缓冲器 |
| {#cnctst-79} | page fault | 页错误（硬件异常语境勿混用“缺页”或“页面故障”） |
| {#cnctst-81} | user mode / supervisor mode / hypervisor | 用户模式（用户态）/ 监管模式（管态）/ 虚拟机监控器 |
| {#cnctst-84} | host / guest | 宿主机 / 客户机 |
| {#cnctst-85} | trap / precise trap / trap handler | 陷阱（作动词译“陷入”）/ 精确陷阱 / 陷阱处理程序 |
| {#cnctst-89} | exception / interrupt / vectored interrupt / non-maskable interrupt (NMI) | 异常（勿译“例外”）/ 中断 / 向量中断 / 不可屏蔽中断 |
| {#cnctst-94} | memory consistency model / sequential consistency | 内存一致性模型 / 顺序一致性 |
| {#cnctst-95} | weak / relaxed memory model / memory barrier | 弱内存模型 / 宽松内存模型 / 内存屏障 |
| {#cnctst-98} | acquire / release / program order | 获取 / 释放 / 程序顺序 |
| {#cnctst-100} | load / store | 加载 / 存储 |
| {#cnctst-101} | atomic operation / atomically / read-modify-write (RMW) / compare-and-swap (CAS) | 原子操作 / 原子地 / 读-改-写 / 比较并交换 |
| {#cnctst-106} | idempotent / non-idempotent / side effect | 幂等 / 非幂等 / 副作用 |
| {#cnctst-110} | latch / flip-flop | 锁存器 / 触发器 |
| {#cnctst-111} | reset / cold reset / warm reset / power-on reset (POR) | 复位（勿混用“重置”）/ 冷复位 / 热复位 / 上电复位 |
| {#cnctst-116} | side-channel attack / control-flow integrity (CFI) | 侧信道攻击（旁路攻击）/ 控制流完整性 |
| {#cnctst-119} | hash function / block cipher / stream cipher | 杂凑函数（哈希函数）/ 分组密码（勿译“块密码”）/ 序列密码（流密码） |
| {#cnctst-124} | relocation / position-independent code (PIC) / reentrant | 重定位 / 位置无关代码 / 可重入 |
| {#cnctst-125} | calling convention / stack frame | 调用约定 / 栈帧 |
| {#cnctst-126} | caller-saved / callee-saved register | 调用者保存寄存器 / 被调用者保存寄存器 |
| {#cnctst-129} | exponent / bias / significand (mantissa) | 阶码（指数）/ 偏置 / 有效数（尾数） |
| {#cnctst-131} | normal / subnormal / gradual underflow | 规格化数 / 非规格化数（次正规数）/ 渐进下溢 |
| {#cnctst-133} | quiet NaN / signaling NaN / payload | 静默 NaN / 信号 NaN / 有效载荷（载荷） |
| {#cnctst-134} | canonical / non-canonical | 规范 / 非规范（勿与 subnormal“非规格化/次正规”混淆） |
| {#cnctst-136} | fused multiply-add (FMA) / saturating arithmetic | 融合乘加 / 饱和运算 |
| {#cnctst-140} | strip-mining / mask / gather / scatter / reduction | 条带挖掘 / 掩码 / 收集 / 分散 / 归约 |

# GB/T 5271 (ISO/IEC 2382:2015)（关键消歧项）
| 编号 | English | 标准中文 |
|---|---|---|
| {#gbt5271-2} | octet / nibble / halfword / word / doubleword / quadword | 八位位组 / 半字节 / 半字（16 位）/ 字（32 位）/ 双字（64 位）/ 四字（128 位） |
| {#gbt5271-5} | field / bit field / table / entry | 字段 / 位域 / 表 / 表项 |
| {#gbt5271-7} | stack / queue | 栈（勿冗译为“堆栈”）/ 队列 |
| {#gbt5271-10} | MSB / LSB / leading zero | 最高有效位 / 最低有效位 / 前导零 |
| {#gbt5271-14} | sign-magnitude / ones' complement / two's complement / biased | 原码 / 反码 / 补码 / 移码（偏置码） |
| {#gbt5271-20} | overflow / underflow / rounding / truncation | 上溢 / 下溢 / 舍入 / 截断（向零截断） |
| {#gbt5271-23} | round up / round down | 向上舍入 / 向下舍入（IEEE 浮点最近舍入勿笼统译为“四舍五入”） |
| {#gbt5271-24} | Hamming weight (population count) / Hamming distance | 汉明重量（置位计数）/ 汉明距离 |
| {#gbt5271-30} | sign-extension / zero-extension | 符号扩展 / 零扩展（勿混用“符号位扩展”） |
| {#gbt5271-31} | logical shift / arithmetic shift / cyclic shift (rotate) | 逻辑移位 / 算术移位 / 循环移位 |
| {#gbt5271-42} | dump / trace | 转储 / 跟踪 |
