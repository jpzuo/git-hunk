# -*- coding: utf-8 -*-
"""生成 git-hunk 项目申报书（DOCX）。

结构参照 MoonBit 生态项目申报模板：基本信息 / 项目简介 / 核心功能范围 / 移植或参考说明。
本项目为原创，第四节改写为「原创性与参考说明」。
"""

from docx import Document
from docx.enum.section import WD_SECTION
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_LINE_SPACING
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor

SONG = "宋体"
HEI = "黑体"
KAI = "楷体"
LATIN = "Times New Roman"

BODY_PT = 12          # 小四
LINE_SPACING = 1.45


# ---------------------------------------------------------------- 基础工具
def set_run_font(run, eastasia=SONG, latin=LATIN, size=BODY_PT, bold=None, color=None):
    run.font.name = latin
    run.font.size = Pt(size)
    if bold is not None:
        run.font.bold = bold
    if color is not None:
        run.font.color.rgb = color
    rpr = run._element.get_or_add_rPr()
    rfonts = rpr.find(qn("w:rFonts"))
    if rfonts is None:
        rfonts = OxmlElement("w:rFonts")
        rpr.append(rfonts)
    rfonts.set(qn("w:ascii"), latin)
    rfonts.set(qn("w:hAnsi"), latin)
    rfonts.set(qn("w:eastAsia"), eastasia)
    rfonts.set(qn("w:cs"), latin)


def set_first_line_indent_chars(paragraph, chars=2, size=BODY_PT):
    """按字符数设置首行缩进（中文排版惯例）。"""
    ppr = paragraph._p.get_or_add_pPr()
    ind = ppr.find(qn("w:ind"))
    if ind is None:
        ind = OxmlElement("w:ind")
        ppr.append(ind)
    ind.set(qn("w:firstLine"), str(int(size * 20 * chars)))
    ind.set(qn("w:firstLineChars"), str(int(chars * 100)))


def keep_with_next(paragraph):
    paragraph.paragraph_format.keep_with_next = True


def shade(cell, hex_color):
    tcpr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), hex_color)
    tcpr.append(shd)


def cell_margins(table, top=60, bottom=60, left=100, right=100):
    tblpr = table._tbl.tblPr
    mar = OxmlElement("w:tblCellMar")
    for tag, val in (("top", top), ("left", left), ("bottom", bottom), ("right", right)):
        node = OxmlElement(f"w:{tag}")
        node.set(qn("w:w"), str(val))
        node.set(qn("w:type"), "dxa")
        mar.append(node)
    tblpr.append(mar)


def fix_table_layout(table, total_width_cm):
    """固定列宽，避免 Word 按内容自动拉伸。"""
    tblpr = table._tbl.tblPr
    tblw = OxmlElement("w:tblW")
    tblw.set(qn("w:w"), str(int(total_width_cm * 567)))
    tblw.set(qn("w:type"), "dxa")
    tblpr.append(tblw)
    layout = OxmlElement("w:tblLayout")
    layout.set(qn("w:type"), "fixed")
    tblpr.append(layout)


def table_borders(table, color="808080", size=4):
    tblpr = table._tbl.tblPr
    borders = OxmlElement("w:tblBorders")
    for edge in ("top", "left", "bottom", "right", "insideH", "insideV"):
        el = OxmlElement(f"w:{edge}")
        el.set(qn("w:val"), "single")
        el.set(qn("w:sz"), str(size))
        el.set(qn("w:space"), "0")
        el.set(qn("w:color"), color)
        borders.append(el)
    tblpr.append(borders)


def repeat_header(row):
    trpr = row._tr.get_or_add_trPr()
    el = OxmlElement("w:tblHeader")
    el.set(qn("w:val"), "true")
    trpr.append(el)


# ---------------------------------------------------------------- 段落构造
def para(doc, text="", size=BODY_PT, bold=False, align=None, eastasia=SONG,
         latin=LATIN, space_before=0, space_after=2.4, indent=True, color=None):
    p = doc.add_paragraph()
    pf = p.paragraph_format
    pf.space_before = Pt(space_before)
    pf.space_after = Pt(space_after)
    pf.line_spacing_rule = WD_LINE_SPACING.MULTIPLE
    pf.line_spacing = LINE_SPACING
    if align is not None:
        p.alignment = align
    if indent:
        set_first_line_indent_chars(p, 2, size)
    if text:
        run = p.add_run(text)
        set_run_font(run, eastasia=eastasia, latin=latin, size=size, bold=bold, color=color)
    return p


def h1(doc, text):
    p = doc.add_paragraph()
    pf = p.paragraph_format
    pf.space_before = Pt(18)
    pf.space_after = Pt(8)
    pf.line_spacing_rule = WD_LINE_SPACING.MULTIPLE
    pf.line_spacing = 1.2
    keep_with_next(p)
    run = p.add_run(text)
    set_run_font(run, eastasia=HEI, latin=LATIN, size=15, bold=True)
    return p


def h2(doc, text):
    p = doc.add_paragraph()
    pf = p.paragraph_format
    pf.space_before = Pt(12)
    pf.space_after = Pt(4)
    pf.line_spacing_rule = WD_LINE_SPACING.MULTIPLE
    pf.line_spacing = 1.2
    keep_with_next(p)
    run = p.add_run(text)
    set_run_font(run, eastasia=HEI, latin=LATIN, size=12.5, bold=True)
    return p


def bullet(doc, text, level=0):
    p = doc.add_paragraph()
    pf = p.paragraph_format
    pf.left_indent = Cm(0.95 + 0.8 * level)
    pf.first_line_indent = Cm(-0.55)
    pf.space_before = Pt(0)
    pf.space_after = Pt(2)
    pf.line_spacing_rule = WD_LINE_SPACING.MULTIPLE
    pf.line_spacing = LINE_SPACING
    mark = "· " if level == 0 else "— "
    run = p.add_run(mark + text)
    set_run_font(run, eastasia=SONG, latin=LATIN, size=BODY_PT)
    return p


def lead_in(doc, text):
    """带项目符号的整段正文（用于「一是……」「二是……」式列举）。"""
    return bullet(doc, text)


def make_table(doc, rows, widths_cm, header=True, first_col_shade=None,
               align_center_cols=None, font_size=10.5):
    """rows: list of list[str]；widths_cm: 列宽。"""
    # 引导句与表格同页
    if doc.paragraphs:
        doc.paragraphs[-1].paragraph_format.keep_with_next = True

    table = doc.add_table(rows=len(rows), cols=len(rows[0]))
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.autofit = False
    table_borders(table)
    cell_margins(table)
    align_center_cols = align_center_cols or []

    for r_idx, row in enumerate(rows):
        trpr = table.rows[r_idx]._tr.get_or_add_trPr()
        cant_split = OxmlElement("w:cantSplit")
        cant_split.set(qn("w:val"), "true")
        trpr.append(cant_split)

        for c_idx, value in enumerate(row):
            cell = table.cell(r_idx, c_idx)
            cell.width = Cm(widths_cm[c_idx])
            cell.text = ""
            p = cell.paragraphs[0]
            p.paragraph_format.space_before = Pt(2)
            p.paragraph_format.space_after = Pt(2)
            p.paragraph_format.line_spacing_rule = WD_LINE_SPACING.MULTIPLE
            p.paragraph_format.line_spacing = 1.2
            if r_idx < len(rows) - 1:
                p.paragraph_format.keep_with_next = True
            if c_idx in align_center_cols:
                p.alignment = WD_ALIGN_PARAGRAPH.CENTER
            run = p.add_run(str(value))
            set_run_font(run, eastasia=SONG, latin=LATIN, size=font_size,
                         bold=(header and r_idx == 0))
            if header and r_idx == 0:
                shade(cell, "EDEDED")
            elif first_col_shade and c_idx == 0:
                shade(cell, "F7F7F7")

    if header:
        repeat_header(table.rows[0])

    # 固定列宽
    fix_table_layout(table, sum(widths_cm))
    for c_idx, width in enumerate(widths_cm):
        for cell in table.columns[c_idx].cells:
            cell.width = Cm(width)
    return table


def add_page_number_footer(section):
    footer = section.footer
    footer.is_linked_to_previous = False
    p = footer.paragraphs[0]
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER

    run = p.add_run("- ")
    set_run_font(run, size=9)

    begin_run = p.add_run()
    fld_begin = OxmlElement("w:fldChar")
    fld_begin.set(qn("w:fldCharType"), "begin")
    begin_run._r.append(fld_begin)
    set_run_font(begin_run, size=9)

    instr_run = p.add_run()
    instr = OxmlElement("w:instrText")
    instr.set(qn("xml:space"), "preserve")
    instr.text = " PAGE "
    instr_run._r.append(instr)
    set_run_font(instr_run, size=9)

    sep_run = p.add_run()
    fld_sep = OxmlElement("w:fldChar")
    fld_sep.set(qn("w:fldCharType"), "separate")
    sep_run._r.append(fld_sep)
    set_run_font(sep_run, size=9)

    value_run = p.add_run("1")
    set_run_font(value_run, size=9)

    end_run = p.add_run()
    fld_end = OxmlElement("w:fldChar")
    fld_end.set(qn("w:fldCharType"), "end")
    end_run._r.append(fld_end)
    set_run_font(end_run, size=9)

    run3 = p.add_run(" -")
    set_run_font(run3, size=9)


# ---------------------------------------------------------------- 文档
def build():
    doc = Document()

    # 默认样式
    normal = doc.styles["Normal"]
    normal.font.name = LATIN
    normal.font.size = Pt(BODY_PT)
    normal.element.rPr.rFonts.set(qn("w:eastAsia"), SONG)

    section = doc.sections[0]
    section.page_width = Cm(21.0)
    section.page_height = Cm(29.7)
    section.top_margin = Cm(2.54)
    section.bottom_margin = Cm(2.54)
    section.left_margin = Cm(3.0)
    section.right_margin = Cm(3.0)
    section.different_first_page_header_footer = True

    # 页码从正文开始计为 1
    sect_pr = section._sectPr
    pg_num = OxmlElement("w:pgNumType")
    pg_num.set(qn("w:start"), "0")
    sect_pr.append(pg_num)
    add_page_number_footer(section)

    content_width = 21.0 - 3.0 - 3.0  # 15 cm

    # ============================ 封面
    for _ in range(3):
        para(doc, "", indent=False, space_after=8)

    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run = p.add_run("项 目 申 报 书")
    set_run_font(run, eastasia=HEI, latin=LATIN, size=30, bold=True)

    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.space_before = Pt(6)
    run = p.add_run("原创开源项目 · 通用科技创新项目申报材料")
    set_run_font(run, eastasia=KAI, latin=LATIN, size=10.5)

    for _ in range(3):
        para(doc, "", indent=False, space_after=10)

    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run = p.add_run("git-hunk")
    set_run_font(run, eastasia=HEI, latin="Times New Roman", size=36, bold=True)

    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.space_before = Pt(8)
    run = p.add_run("以 Hunk 为一等公民的跨平台 Git 桌面开发工具")
    set_run_font(run, eastasia=HEI, latin=LATIN, size=15)

    for _ in range(5):
        para(doc, "", indent=False, space_after=10)

    cover_rows = [
        ("参 赛 者", "左金谱"),
        ("联系方式", "13315199942"),
        ("开源仓库", "https://github.com/jpzuo/git-hunk"),
        ("申报日期", "2026 年 12 月"),
    ]
    for label, value in cover_rows:
        p = doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p.paragraph_format.space_after = Pt(10)
        r1 = p.add_run(f"{label}：")
        set_run_font(r1, eastasia=HEI, latin=LATIN, size=12)
        r2 = p.add_run(value)
        set_run_font(r2, eastasia=SONG, latin=LATIN, size=12)

    doc.add_page_break()

    # ============================ 一、基本信息
    h1(doc, "一、基本信息")

    info_rows = [
        ("项目名称", "git-hunk：以 Hunk 为一等公民的跨平台 Git 桌面开发工具"),
        ("参赛者", "左金谱"),
        ("联系方式", "13315199942"),
        ("GitHub 仓库链接", "https://github.com/jpzuo/git-hunk"),
        ("项目方向", "桌面开发工具 / 版本控制与 Diff-Merge 交互基础设施"),
        ("是否为移植项目", "否，本项目为原创项目（详见第四节）"),
        ("技术栈", "Tauri 2、Rust（libgit2 / git2）、React 19、TypeScript、Vite"),
        ("项目许可证", "MIT"),
        ("当前版本", "v0.2.0"),
        ("支持平台", "Windows（主）、macOS、Linux"),
    ]
    make_table(doc, info_rows, [4.0, content_width - 4.0], header=False,
               first_col_shade=True, font_size=10.5)

    # ============================ 二、项目简介
    h1(doc, "二、项目简介")

    h2(doc, "2.1 项目定位")
    para(doc, "git-hunk 是一款以 Git 为主要工作入口的跨平台桌面开发工具。与把版本控制折叠进侧边栏的通用 IDE "
              "不同，git-hunk 把变更、暂存、提交、分支、远端同步、Stash、标签、历史浏览与提交审查放在同一个窗口的"
              "主界面上，日常 Git 操作不必再切回终端敲命令。项目名中的 hunk 点明了核心差异：所有变更都以 hunk"
              "（差异块）为单位被可视化、暂存、撤销与对比，hunk 既是数据模型的一等对象，也是交互的一等入口。")
    para(doc, "项目面向需要在桌面环境中高频使用 Git 的开发者、需要向非 Git 专家交付可操作版本控制界面的团队，"
              "以及需要在教学与培训中直观演示 hunk 拆分、分支拓扑与冲突解决过程的场景。")

    h2(doc, "2.2 技术架构")
    para(doc, "项目采用 Tauri 2 + React 19 + TypeScript 的前后端分离结构。Rust 侧通过 git2（libgit2）承担状态、"
              "索引与差异的高频读取；提交、同步与 hunk 补丁等需要与用户本地 Git 配置保持一致的操作，交由系统 git "
              "命令行执行，从而天然遵循用户的 hooks、签名与凭据配置。整体数据流为：git2 / git CLI → Rust 命令层 → "
              "Tauri invoke 与 event → 前端状态 → UI。")
    para(doc, "一致性上有三条约束：每次请求显式绑定工作区，后台任务不会读到错误的仓库；同一仓库的写操作串行协调，"
              "避免索引写冲突；危险操作先确认、hunk 操作校验预览时的内容版本、执行后刷新状态，避免“看到的”与"
              "“改到的”不一致。")

    h2(doc, "2.3 当前进展")
    para(doc, "截至 2026 年 12 月，项目已完成 M0 技术地基与 P1 / P2 主体能力，主流程可完整闭环。关键指标如下：")

    metric_rows = [
        ("指标", "当前值", "说明"),
        ("代码规模", "约 3.9 万行", "前端 98 个 TS/TSX 文件 21,275 行；Rust 31 个源文件 17,950 行"),
        ("界面组件", "40 余个", "Source Control、提交图、审查页、冲突工作台、命令面板等"),
        ("自动化测试", "103 项 Rust 用例", "含真实临时仓库与本地 bare remote 的端到端用例"),
        ("前端测试", "17 个测试文件", "vitest + jsdom；另有 Playwright 界面工作流回归"),
        ("前端包体", "455 kB / gzip 128 kB", "优化前 801 kB / gzip 238 kB，降幅约 43%"),
        ("持续集成", "三平台", "GitHub Actions 执行测试、打包与 Release 发布"),
        ("交付形态", "自动更新", "合入 main 自动发版，签名齐备后公开 Release"),
    ]
    make_table(doc, metric_rows, [3.2, 4.2, content_width - 7.4],
               header=True, align_center_cols=[0], font_size=10)

    para(doc, "上表数据取自仓库当前的源码统计、测试用例与构建产物记录，不含尚未实现的规划能力。",
         space_before=6, size=10.5)

    # ============================ 三、核心功能范围
    h1(doc, "三、核心功能范围")
    para(doc, "git-hunk 的功能按“工作区—变更—历史—协作—检索—工程化”六个层面组织，覆盖日常 Git 操作的完整闭环。")

    h2(doc, "3.1 多工作区与仓库管理")
    bullet(doc, "多工作区标签页：同时打开多个仓库，Ctrl+Tab 切换，各标签独立缓存视图状态。")
    bullet(doc, "启动懒恢复：先展示全部历史标签，仅恢复上次活跃仓库，其余点击后按需加载；目录与 Git 状态分开读取，"
                "避免所有仓库扫描完才出界面。")
    bullet(doc, "仓库管理中心：别名、项目分组、最近打开、Git Worktree 自动发现与批量导入。")
    bullet(doc, "命令面板创建 Git Worktree：支持新建或复用本地分支，选择目录与分组，创建后直接打开为新工作区；"
                "公共 Git 目录共享写锁，未提交更改保留在原工作区。")
    bullet(doc, "工作区文件目录：树形浏览与只读预览（代码 / Markdown / 图片），Shiki 语法高亮在 Worker 中运行。")

    h2(doc, "3.2 Hunk 级变更管线（核心能力）")
    bullet(doc, "Source Control 面板：Staged / Unstaged / Untracked 分组，文件级与 hunk 级的 stage / unstage / discard。")
    bullet(doc, "批量操作：暂存全部、取消暂存全部（含仅已跟踪、仅未跟踪）、放弃全部更改、清理未跟踪文件。")
    bullet(doc, "版本化补丁：hunk 操作必须携带展示时的内容版本，内容变更后拒绝执行并要求刷新，避免按过期序号改错块；"
                "补丁临时文件安全分配并自动清理。")
    bullet(doc, "对比视图：工作区 diff、提交 diff、Stash diff 统一入口，打开为独立对比标签页。")

    h2(doc, "3.3 提交与发布")
    bullet(doc, "快速提交：提交框、Ctrl+Enter、Amend 修改上次提交、Undo 撤回上次提交、Conventional Commits 表单。")
    bullet(doc, "提交经系统 Git 执行，遵循 hooks 与签名配置；hooks 或签名失败时阻止提交并保留提交草稿。")
    bullet(doc, "发布分支：显式选择远端及目标名称，支持设置不同名上游，推送成功后才更新本地配置。")

    h2(doc, "3.4 历史与提交审查")
    bullet(doc, "提交关系图：DAG 泳道渲染 + 虚拟滚动，分支 / 远程分支 / 标签引用徽章，ahead / behind 指示。")
    bullet(doc, "过滤与分页：按分支范围、关键词过滤历史；后台读游标续读，跨页保留泳道状态，缓存有界，"
                "关闭工作区时释放读线程。")
    bullet(doc, "提交审查页：左侧可折叠文件树，右侧全文双栏对比（修改前 / 修改后，全量展开）。")

    h2(doc, "3.5 分支、远端、Stash 与标签")
    bullet(doc, "分支：创建 / 切换 / 重命名 / 删除（本地与远端）；合并支持普通合并、生成合并提交与仅快进三种方式。")
    bullet(doc, "远端：Fetch（含 prune、全部远端）；Pull 先获取并固定版本，再选择合并 / Rebase / 仅快进整合；"
                "Push 明确单一目标，并以固定 OID lease 保护，防止远端已被他人推进时误覆盖。")
    bullet(doc, "同步分阶段确认：整合完成后单独确认推送；冲突后可继续或中止，失败时立即返回并保留阶段与错误。")
    bullet(doc, "Stash：保存（可含未跟踪文件、可保留暂存区）、pop / apply / drop / clear、从 Stash 创建分支。")
    bullet(doc, "标签：创建（annotated / lightweight）、删除、推送、检出，支持一键推送全部标签。")

    h2(doc, "3.6 冲突解决闭环")
    bullet(doc, "三栏合并编辑器：逐块接受与手工编辑、二进制版本选择，基于 CodeMirror 合并视图实现。")
    bullet(doc, "草稿保护：工作区与内容版本双重校验，本机草稿持久化，关闭后可恢复。")
    bullet(doc, "解决并暂存后可继续或中止 merge / rebase / cherry-pick / revert，并提示尚未暂存的解决方案。")

    h2(doc, "3.7 检索与脚本")
    bullet(doc, "全局内容搜索：完整扫描当前筛选范围，不按结果数量或耗时截断；支持正则、大小写、整词与包含 / 排除过滤。")
    bullet(doc, "搜索会话：结果分批落盘、增量进度、分页显示与虚拟滚动，可随时停止并保留已得结果；默认遵循 .gitignore。")
    bullet(doc, "文件名搜索：按名称快速跳转文件。")
    bullet(doc, "项目脚本运行器：自动解析多生态脚本（package.json、Cargo.toml 等），并发运行、实时输出、停止 / 重启。")

    h2(doc, "3.8 体验、安全与工程化")
    bullet(doc, "命令面板（Ctrl+Shift+P）：统一触达 Git / 视图 / 工作区命令，模糊匹配并给出禁用原因。")
    bullet(doc, "原生集成：无边框自绘窗口、系统托盘、单实例运行、外部编辑器 / 资源管理器 / 终端联动、界面缩放。")
    bullet(doc, "安全策略：生产 CSP、DOMPurify 净化 Markdown、阻止外部图片自动请求；大文件阈值前置到读取与生成补丁之前"
                "（diff 与合并约 2 MiB、文本预览 5 MiB、图片预览 25 MiB）。")
    bullet(doc, "交付链路：三平台 CI 打包、内置自动更新、发版配置校验脚本。")

    # ============================ 四、原创性与参考说明
    h1(doc, "四、原创性与参考说明")
    para(doc, "本项目为原创项目而非移植项目，因此本节说明原创性、依赖生态与当前取舍边界。")

    h2(doc, "4.1 原创性声明")
    para(doc, "本项目为本人原创，独立完成需求定义、架构设计、前后端实现、测试与发布流程，未基于任何既有 Git 客户端"
              "的代码库做二次开发或翻译式移植。项目自 2026 年 11 月 25 日首次提交起持续迭代，原创代码、文档与自绘"
              "应用图标均以 MIT 协议开源，仓库地址为 https://github.com/jpzuo/git-hunk。")

    h2(doc, "4.2 是否为移植项目")
    para(doc, "否。git-hunk 的全部界面、状态管理、Git 命令编排、hunk 数据模型与布局算法均为自行设计与实现；"
              "底层通过 git2 crate 调用 libgit2 作为 Git 对象库，属于对通用底层能力的链接使用，而非对某个上游客户端"
              "的功能移植。")

    h2(doc, "4.3 参考的开源项目与许可证")
    para(doc, "项目在实现中参考了 Git 官方文档、libgit2 接口文档与 Tauri 官方示例，主要第三方依赖及其许可证如下：")

    dep_rows = [
        ("依赖", "用途", "许可证"),
        ("libgit2（经 git2 crate）", "Git 仓库读取、索引与差异计算", "GPL-2.0 with linking exception"),
        ("Tauri 2", "桌面壳、IPC、托盘、自动更新", "MIT / Apache-2.0"),
        ("React 19 + TypeScript", "前端界面与类型系统", "MIT / Apache-2.0"),
        ("CodeMirror 6（@codemirror/merge）", "三方合并与差异编辑", "MIT"),
        ("Shiki", "代码语法高亮（Worker 内运行）", "MIT"),
        ("marked + DOMPurify", "Markdown 渲染与安全净化", "MIT / Apache-2.0 或 MPL-2.0"),
    ]
    make_table(doc, dep_rows, [5.2, 5.4, content_width - 10.6], header=True, font_size=9.5)

    para(doc, "libgit2 采用 GPL-2.0 并附带链接例外条款，允许以动态或静态方式链接而不要求调用方同样以 GPL 发布，"
              "因此本项目选择 MIT 许可发布不与之冲突。", space_before=6)

    h2(doc, "4.4 开源许可与第三方素材权利说明")
    para(doc, "本项目原创代码、文档与自绘应用图标均以 MIT 协议发布，LICENSE 文件保持 MIT 全文不变；仓库当前不分发"
              "任何第三方标识、图标或字体。随仓库与安装包分发的素材及其来源如下：")
    asset_rows = [
        ("素材", "来源与许可", "说明"),
        ("public/app-icon.svg", "本项目自行绘制，MIT", "应用图标源文件，同时用作网页 favicon"),
        ("src-tauri/icons/*", "由 app-icon.svg 生成（pnpm tauri icon），MIT 派生", "桌面端与安装包图标，可随时由源文件再生"),
        ("tauri.svg / vite.svg / react.svg", "create-tauri-app 模板残留，已删除", "均未被任何代码引用，不进入当前构建产物"),
    ]
    make_table(doc, asset_rows, [4.6, 5.6, content_width - 10.2], header=True, font_size=9.5)
    para(doc, "需要说明的是：v0.2.0 至 v0.2.2 的源码包与安装包曾因模板残留包含 public/tauri.svg（Tauri 官方标识）。"
              "该文件从未被界面代码引用，也未做修改；Tauri 官方仓库将其 Logo 单列为 CC-BY-NC-ND，并署名原设计者"
              " Alve Larsson、Daniel Thompson-Yvetot 与 Guillaume Chau。本项目已在 v0.2.3 删除该文件，并在仓库根目录的"
              " THIRD-PARTY-NOTICES.md 中补充上述署名与许可说明，覆盖已分发版本；旧标签与已签名产物不做改写，"
              "以保持更新链路可验证。本项目与 Tauri 官方无隶属关系，亦不声称获得其背书。", space_before=6)
    para(doc, "为防止同类问题回潮，仓库新增 scripts/verify-licensing.mjs 校验：public/ 采用素材白名单，SVG 扫描已知"
              "第三方标识特征，tauri.conf.json 图标引用与 favicon 指向做存在性检查；该守卫已接入 CI 前端测试阶段，"
              "本地可执行 pnpm verify:licensing 复核。", space_before=6)

    h2(doc, "4.5 与同类工具的差异")
    bullet(doc, "相对 GitHub Desktop、SourceTree、Fork、Tower 等图形客户端：hunk 级操作是主模型而非附属功能，"
                "并把 DAG 提交图、全量内容搜索、Worktree 创建与脚本运行器整合进同一个窗口。")
    bullet(doc, "相对 VS Code 内置 Source Control：Git 不依附于某个编辑器侧栏，Source Control 与命令面板即主界面，"
                "不绑定特定编辑器生态。")
    bullet(doc, "相对命令行：所有写操作有可读预览与确认，hunk 操作有内容版本校验，降低误操作与“改错块”的成本。")

    h2(doc, "4.6 当前简化与取舍")
    para(doc, "为如实反映项目状态，明确列出本期未纳入或尚未完成验收的部分：")
    bullet(doc, "已实现并具备回归覆盖：多工作区、hunk 管线、提交 / amend / undo、分支合并、远端同步、Stash、标签、"
                "冲突闭环、历史图、审查页、全量搜索、Worktree 创建、脚本运行器、自动更新。")
    bullet(doc, "尚未纳入本期：AI 辅助（commit message、冲突建议、自然语言命令）、内嵌 PTY 终端、交互式 rebase、"
                "Reflog、Blame、Squash 合并，以及初始化 / 克隆的完整产品入口。")
    bullet(doc, "平台边界：Windows 优先并完成实机验证；macOS / Linux 已接入 CI 构建与打包，尚未做完整功能验收。")
    bullet(doc, "性能边界：历史采用可续读游标与有界缓存，但十万级提交仓库的跨平台耗时仍需实测；变更自动刷新采用"
                "约 1.5 秒轮询采样，尚不是原生文件系统 watch。")

    # ============================ 五、后续计划
    h1(doc, "五、后续计划")
    para(doc, "按“先把主流程做扎实，再扩展智能与终端能力”的顺序推进，计划如下：")

    plan_rows = [
        ("阶段", "时间", "目标"),
        ("第一阶段", "2027 年 1 月—3 月", "补齐初始化 / 克隆入口与 Squash 合并，完成 macOS / Linux 实机验收，"
                                        "产出十万级提交仓库的三平台性能基准"),
        ("第二阶段", "2027 年 4 月—6 月", "交互式 rebase、Reflog 与 Blame，完善大仓库场景下的历史与搜索体验"),
        ("第三阶段", "2027 年 7 月—9 月", "AI 辅助能力落地：commit message 生成、冲突解决建议与 diff 总结，"
                                        "坚持“建议须人工确认、可一键撤销”"),
        ("第四阶段", "2027 年 10 月—12 月", "内嵌 PTY 终端与命令面板打通，形成不依赖外部终端的完整闭环"),
    ]
    make_table(doc, plan_rows, [2.4, 4.6, content_width - 7.0], header=True, font_size=10)

    para(doc, "以上计划以当前代码基线为起点，具体排期会随社区反馈与实际验收结果调整。", space_before=6, size=10.5)

    doc.save("git-hunk项目申报书.docx")
    print("saved")


if __name__ == "__main__":
    build()
