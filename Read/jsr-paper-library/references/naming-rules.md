# 论文 PDF 命名规则

使用 `期刊缩写 - 年份 - 第一作者姓氏 - 题目.pdf`。字段之间用半角连字符，两侧各一个空格。题目内部的连字符保持原样。

例如，`Proc Natl Acad Sci USA - 2018 - Schiro - GoAmazon2014-5 campaign points to deep-inflow approach to deep convection across scales.pdf`。

## 浏览器自动整理

首次发现一篇新论文时，离线读取 PDF 信息字典、XMP 和首页文字，核对题目、第一作者、期刊及发表年份。题目与署名无法核实、资料有冲突或信息不全时保留原名，已识别的字段可在“待整理”中核对。扫描版图片不会自动做 OCR。无法确认的期刊缩写或附件标识需人工确认。

可在设置中开启 Crossref 核实。仅通过 DOI 查询，检查返回的 DOI、文献类型和本地证据是否吻合。优先采用正式卷期年份。联网查询失败时仍可依据完整的本地信息整理。

同名目标已有其他内容时按顺序添加编号。目标内容相同或来源文件发生变化时不覆盖。只使用浏览器支持的原地改名，保留整理记录，允许撤销。按文件修改时间筛选时，改名后以磁盘实际时间为准。

## Agent 手动改名

命令行扫描本身不改名。用 `python -B scripts/library.py --library "D:\文献" rename <文献ID>` 预览，可以一次列出多个 ID。核对来源和目标路径后，加 `--apply` 执行。每篇只处理预览列出的那份 PDF。有多个副本时，其他副本保持原样。

## 核对字段

- 核对 PDF 文件头、非零页数及首页标题或 DOI。以出版方文章页和论文首页为依据。需要联网核对时，可使用 Crossref 或 PubMed。无法核实的字段留待补充，保留原文件名。
- 期刊使用通行英文缩写，去掉缩写句点，例如 `Atmos Chem Phys`、`J Atmos Sci`、`J Clim`、`J Adv Model Earth Syst`、`J Fluid Mech`、`Mon Wea Rev`。Nature 等通常不缩写的期刊保留原名，子刊使用各自的名称。
- 年份取正式卷期的年份。尚未分配卷期时使用在线发表年份。避免根据下载时间或 DOI 推算。
- 作者仅用第一作者的姓氏，保留前缀、空格、连字符和重音，如 `de Roode`。省去名字、首字母、其他作者和 et al.。
- 题目使用原文，保留中文、重音字符和原有标点。将 HTML 和公式排版转为可读纯文本，如 CH4、NOx。

## 附件与冲突

- 补充 PDF 在题目后加 ` - SI - 原附件标识`，审稿 PDF 加 ` - PeerReview - 原附件标识`。分别验证正文和附件，非 PDF 附件保留原名。
- 文件名会合并多余空白、将 Windows 禁用字符换为对应的全角字符。路径过长时只缩短题目并追加短哈希。目录本身过长时停止改名。
- 同名且内容相同会保留两份原文件并报告重复。同名但内容不同会追加 ` (2)`、` (3)` 等编号，避免覆盖。改名后以实际路径为准，已有下载清单也应同步更新。

## 独立处理尚未入库的 PDF

先确认书目信息和目标名称。独立脚本直接改名，不更新库。已入库的 PDF 使用上面的文献 ID 流程。

    python -B scripts/rename_single.py --pdf "下载文件.pdf" --journal "J Clim" --year 2024 --author Li --title "Original title"

补充 PDF 加上 --kind SI --label MOESM1，审稿 PDF 使用 --kind PeerReview 和实际附件标识。
