# 离线文献库与 Agent 命令

网页无需任何环境。下列命令在技能目录中运行，使用 Python 3.10 及以上和 SQLite 3.38 及以上。普通部署、扫描、搜索和迁移只用标准库。深度提取 PDF 信息与截图需要 PyMuPDF，Agent 导入图片需要 Pillow。仅在 Agent 环境按需安装 requirements.txt 中的包。

## 默认部署和检查

```powershell
$root = "D:\文献"
python -B scripts/library.py init $root
python -B scripts/library.py init "D:\论文" --tag-path "D:\论文\对流"
python -B scripts/library.py --library $root catalog
python -B scripts/library.py --library $root scan
python -B scripts/library.py --library $root verify
```

指定已存在的文献根目录。部署后双击根目录下的 `paper-library.html` 即可打开文献库。首次可多次传 --tag-path。重复 init 更新模板并增量扫描，保留库编号。更新前先保存网页编辑。scan 根据相对路径、字节数和毫秒修改时间判断变化，只对新增或变化的文件计算 SHA-256。网页打开或刷新时会直接读取 PDF 修改时间（`File.lastModified`）并更新 `files[].mtime`（Unix 毫秒），无需 Agent 补录。`search --view recent` 和网页“最近 7 天”均取现存副本中最新的修改时间，包含恰好 168 小时前至当前时刻的文献。全部副本缺失、修改时间未知或在未来的文献不计入。`--sort recent` 仍按首次入库时间排序。verify 重新核对所有在库 PDF 和图片关联。命令返回 UTF-8 JSON，检查退出码、errors 和每项改名结果。

## 新文献自动整理

- `init` 和 `scan` 只登记新增 PDF，不直接修改文件名。新版命令发现的新增记录会排入 `importQueue`，在下次授权打开网页或刷新时处理一次。手动更新书目、文件已变化或已移动时会跳过对应任务。旧版索引中的待整理记录不会自动入队。
- 网页直接扫描时，只有以前未登记的内容哈希和新路径才会触发自动提取。同一内容只处理一个副本。外部改名、恢复缺失文件、原路径上的内容变化以及调整设置都不会对旧记录启动改名。
- `autoImport` 保存 `extract`、`rename`、`crossref` 三项设置。无配置时默认离线提取、可靠时改名，联网关闭。启用联网后，只有唯一 DOI 且本地信息未发现冲突时才向 `https://api.crossref.org/works/` 串行查询。失败时可继续离线使用。
- `importHistory` 保存文献 ID、时间、相对路径、结果及提示。网页先写入原路径与计划，再核对文件内容、目标名称和权限，使用浏览器提供的同目录改名。发生中断后刷新按哈希核对实际位置，不重复执行未完成的计划。浏览器不支持原地改名时保留原名。在“设置与备份 → 整理记录”撤销成功的改名。
- 网页备份不包含原 PDF。恢复时沿用当前的联网和整理设置，不执行备份中的旧队列。发生异常时先按下文核对锁标记及备份。
- 内置 PDF.js 6.5.438 和中文 CMap，许可位于 `assets/web/PaperLibrary/assets/libs/`。只在读取新增论文时加载，网页日常使用无需安装依赖。

## 一次性迁移

在旧版设置中退出服务，关闭修改该目录的程序。确保同级磁盘能再存一份完整目录。核实旧库只登记该根目录。多个外部来源需要先分别整理。

```powershell
python -B scripts/library.py migrate $root
python -B scripts/library.py --library $root verify
```

先将整个目录复制到同级的“文献-before-html-时间戳”，包括 PDF、旧程序、数据库和图片。逐文件比对 SHA-256 后读取备份生成 JSON，再核对 ID、分类、元数据、笔记、图片及关联。检查 verified 和 backup。上次已创建完整备份且尚未生成 data 时，可在 migrate 后加 --existing-backup "完整备份路径" 重新完整校验后继续。

旧程序和 SQLite 保留。迁移后只用 HTML 继续编辑，两版不会互相同步。迁移前副本可在独立位置恢复整个旧库。日常备份仅包含书目、分类、笔记及关联图片。

## 分类、检索与改名

下文的 P1、P2、N1 代表真实文献与笔记 ID。各子命令支持 --help。

```powershell
python -B scripts/library.py --library $root search --view recent
python -B scripts/library.py --library $root search --view incomplete
python -B scripts/library.py --library $root search "降水" --tag 对流 --tag 观测 --mode all --group 甲组 --since 2022 --has-images
python -B scripts/library.py --library $root show P1
python -B scripts/library.py --library $root tag add 对流 P1 P2
python -B scripts/library.py --library $root tag remove 观测 P2
python -B scripts/library.py --library $root group add 甲组 P1
python -B scripts/library.py --library $root group rename 甲组 气象组
python -B scripts/library.py --library $root metadata P1
python -B scripts/library.py --library $root update P1 --journal "J Clim" --year 2024 --author Li --title "Original title"
python -B scripts/library.py --library $root rename P1 P2
python -B scripts/library.py --library $root rename P1 P2 --apply
```

tag 和 group 均有 list、create、add、remove、rename、delete。metadata 提供核对线索，确认信息后再 update。重命名先遵循 [命名规则](naming-rules.md)，用户确认预览后执行。

## 多级标签分区

在文献根目录对应的库中操作。下面的 S1、S2 代表创建时返回或用 section list 查询的分区 ID。root 表示顶层。各操作独立，示例中的删除仅用于说明命令。

    python -B scripts/library.py --library $root section list
    python -B scripts/library.py --library $root section create 研究方向
    python -B scripts/library.py --library $root section create 云与降水 --parent S1
    python -B scripts/library.py --library $root tag move 对流 观测 --section S2
    python -B scripts/library.py --library $root tag color 对流 "#007aff"
    python -B scripts/library.py --library $root tag color 对流 auto
    python -B scripts/library.py --library $root search --section S1 --year 2025
    python -B scripts/library.py --library $root section rename S2 云与对流
    python -B scripts/library.py --library $root section move S2 --parent root
    python -B scripts/library.py --library $root tag move 观测 --section root
    python -B scripts/library.py --library $root section delete S2

分区路径可多级，同级分区不能重名。主题标签名在全库唯一，移动只改变所属分区。父分区的数量和筛选结果包含所有后代标签对应的文献，按文献 ID 去重。删除分区后，所属标签和直接下级分区移到上一级。若产生同级重名，先改名再操作。分区用索引中的 sections 保存，标签字段 section 指向分区 ID，空值或缺失表示顶层。

标签自定义颜色用带引号的 `#RRGGBB`，用 `auto` 可恢复按名称配色。网页拖放可混排标签和分区。同级节点的可选字段 `order` 从 0 开始，未排序的节点排在后面。标签的可选字段 `color` 和顺序在改名、扫描和备份时保留。跨分区的命令行移动会重置被移动项在新位置的顺序，子分区内部顺序保持不变。

## 课题组与来源目录

网页里可以右键改名、改色或删除，在各自列表内拖动排序。`group list` 返回课题组名称、数量及已设置的 `color` 和 `order`。`catalog` 的 `sourcePrefs` 数组按原始相对路径 `id` 记录来源目录的显示名、颜色、顺序和隐藏状态，根目录用 `.` 表示。修改显示名不改路径，删除来源目录仅隐藏侧栏入口，可在“管理来源目录”中恢复显示。按原始相对路径筛选和扫描，不用别名拼接文件路径。

## 笔记、提图与备份

```powershell
python -B scripts/library.py --library $root note list P1
python -B scripts/library.py --library $root note add P1 --title "机制" --page 6 --figure "Fig. 3" --text "图注摘要" --image "D:\截图.png" --caption "观测结果"
python -B scripts/library.py --library $root extract P1 --page 6 --rect 40 120 550 480 --figure "Fig. 3" --text "对比试验"
python -B scripts/library.py --library $root note update P1 N1 --version 1 --text "修订说明"
python -B scripts/library.py --library $root note delete P1 N1 --version 2
python -B scripts/library.py --library $root export P1 P2 --out "D:\导出空目录"
python -B scripts/library.py --library $root backup
python -B scripts/library.py --library $root restore "copy-实际备份名" --apply
```

页码从 1 开始。rect 是 PDF 页左上角为原点的 x0 y0 x1 y1，单位为点。核对实际区域后再写入。--image 和 --caption 可重复。更新笔记正文会保留原图并替换正文格式。恢复前自动保存当前数据，恢复后刷新网页。

## 存储和冲突处理

- PaperLibrary/data/library.json 保存格式、库 ID、revision、阅读设置、papers、files、labels、paper_labels。文件路径相对文献根目录，副本共用 paper_id。
- data/notes/文献ID.json 保存该篇的 revision、notes、attachments。笔记 HTML 图片地址相对入口，附件表路径相对 PaperLibrary。删除笔记解除关联并保留图片文件。IndexedDB 仅尝试保存目录句柄。
- 写入时使用 data/locks 临时标记并检查文件 revision 和笔记 version。Agent 在内存中查询，落盘用临时文件替换。冲突时先比较原稿与新版。异常中断后若持续提示写入冲突，关闭相关页面和 Agent 任务，备份数据并核实无写入进程后再移出遗留锁标记。避免通过同步盘在多台电脑同时编辑。
