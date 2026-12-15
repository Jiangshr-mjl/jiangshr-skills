---
name: jsr-paper-rename
description: 在下载、保存或整理学术论文 PDF 时，将文件统一命名为“期刊缩写 - 年份 - 第一作者姓氏 - 题目.pdf”。适用于单篇和批量文献下载的收尾步骤，与文献下载技能配合使用；不用于普通非论文 PDF。
---

# 文献 PDF 统一命名

每次替用户下载论文 PDF，都在验证下载成功后、交付前应用此规则。用户当次指定其他名称时以当次要求为准。本技能是工作流指引，不是后台文件夹监控服务。

## 字段规则

- 正文：`期刊缩写 - 年份 - 第一作者姓氏 - 题目.pdf`，字段之间使用半角连字符，分隔符两侧各保留一个空格（` - `）。题目内部的连字符保持原样。
- 期刊使用通行英文缩写，不带缩写句点，例如 `Proc Natl Acad Sci USA`、`Atmos Chem Phys`、`J Atmos Sci`、`J Clim`、`J Adv Model Earth Syst`、`J Fluid Mech`、`Mon Wea Rev`。Nature 等通常不缩写的期刊保留名称；不可将子刊统称 Nature。必要时核对期刊缩写，不凭空编造。
- 年份使用正式卷期引用年份；尚未分配卷期时使用在线发表年份，不用下载年份或 DOI 字符串推断。
- 作者默认仅使用第一作者姓氏，例如 `Schiro`、`Hong`；保留姓氏中的前缀、空格、连字符和重音，如 `de Roode`。不加入名字或名字首字母，不展开其他作者，不追加 et al.。脚本的 `--author` 参数须传入已核实的姓氏。
- 题目保留原文，不翻译或随意缩写。将 HTML 标签和公式排版转为可读纯文本，如 CH4、NOx；保留中文和重音字符。
- 元数据优先依据出版方文章页或 PDF 首页，必要时用 Crossref/PubMed 核对。缺失字段先补查；无法核实则保留临时文件并报告，不编造。
- 补充 PDF 使用相同前缀加 ` - SI - 原附件标识.pdf`；审稿文件使用 ` - PeerReview - 原附件标识.pdf`。非 PDF 附件保留原名，与文章放在同一交付目录。


命名示例：`Proc Natl Acad Sci USA - 2018 - Schiro - GoAmazon2014-5 campaign points to deep-inflow approach to deep convection across scales.pdf`。

## 执行

先通过合法来源下载，检查 PDF 文件头、非零页数，并从首页文字核对标题或 DOI。下载权限、补充材料范围由当前任务及下载技能决定。

使用 [scripts/rename_pdf.py](scripts/rename_pdf.py) 执行命名：

```powershell
python scripts/rename_pdf.py --pdf "下载文件.pdf" --journal "Nature" --year 2026 --author "Zhu" --title "Atmospheric CH4 plateau sustained by NOx emission rise and southward shift"
```

补充材料另加 `--kind SI --label "MOESM1"`；审稿材料使用 `--kind PeerReview`。脚本将 Windows 禁用字符替换为全角对应字符、合并多余空白；路径过长时仅截短题目并加哈希，不生成 `.metadata.json` 或其他元数据文件。同名相同内容复用已有目标，同名不同内容添加编号，不覆盖文件。正文与补充文件分别验证后调用。

交付前检查实际文件名。默认仅保留重命名后的 PDF，不额外生成元数据文件、原名备份或重命名对照清单；用户明确要求时再提供记录。已有下载清单中的路径须同步为改名后的路径。此命名偏好优先于其他下载技能的默认文件名范例。
