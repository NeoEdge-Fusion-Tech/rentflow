"""Render an AnnualReport snapshot to PDF with ReportLab."""

import html
import io
from datetime import date, datetime

from reportlab.graphics.charts.barcharts import VerticalBarChart
from reportlab.graphics.shapes import Drawing, Rect, String
from reportlab.lib import colors
from reportlab.lib.enums import TA_RIGHT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import inch, mm
from reportlab.platypus import (
    Paragraph,
    SimpleDocTemplate,
    Spacer,
    Table,
    TableStyle,
)

from payment.utils import _PDF_SAFE_CURRENCY_SYMBOLS, _brand_colors, _load_logo_flowable

INK = colors.HexColor("#0f172a")
MUTED = colors.HexColor("#64748b")
RULE = colors.HexColor("#e2e8f0")
ZEBRA = colors.HexColor("#f8fafc")
GOOD = colors.HexColor("#15803d")
BAD = colors.HexColor("#b91c1c")
SERIES_A = colors.HexColor("#2563eb")
SERIES_B = colors.HexColor("#f59e0b")

PAGE_W = A4[0] - 36 * mm


def _currency_prefix(currency):
    symbol = (currency or {}).get("symbol") or ""
    code = (currency or {}).get("code") or ""
    if symbol in _PDF_SAFE_CURRENCY_SYMBOLS:
        return symbol
    return f"{code} " if code else (symbol or "")


class _Fmt:
    def __init__(self, currency):
        self.prefix = _currency_prefix(currency)

    def money(self, v):
        v = float(v or 0)
        sign = "-" if v < 0 else ""
        return f"{sign}{self.prefix}{abs(v):,.2f}"

    @staticmethod
    def num(v):
        return f"{int(v or 0):,}"

    @staticmethod
    def pct(v):
        return "—" if v is None else f"{v:.1f}%"

    @staticmethod
    def change(v):
        if v is None:
            return "—"
        return f"{'+' if v >= 0 else ''}{v:.1f}%"


def _styles(brand):
    ss = getSampleStyleSheet()
    return {
        "title": ParagraphStyle(
            "t",
            parent=ss["Title"],
            fontSize=20,
            leading=24,
            textColor=INK,
            alignment=0,
            spaceAfter=2,
        ),
        "sub": ParagraphStyle("s", parent=ss["Normal"], fontSize=10, textColor=MUTED),
        "h2": ParagraphStyle(
            "h2",
            parent=ss["Heading2"],
            fontSize=12.5,
            textColor=brand,
            spaceBefore=14,
            spaceAfter=6,
            keepWithNext=1,
        ),
        "body": ParagraphStyle(
            "b", parent=ss["Normal"], fontSize=9, leading=12, textColor=INK
        ),
        "small": ParagraphStyle(
            "sm", parent=ss["Normal"], fontSize=7.5, leading=10, textColor=MUTED
        ),
        "kpi_label": ParagraphStyle(
            "kl", parent=ss["Normal"], fontSize=7.5, textColor=MUTED, leading=9
        ),
        "kpi_value": ParagraphStyle(
            "kv",
            parent=ss["Normal"],
            fontSize=10.5,
            leading=13,
            textColor=INK,
            fontName="Helvetica-Bold",
        ),
        "cell": ParagraphStyle(
            "c", parent=ss["Normal"], fontSize=8, leading=10, textColor=INK
        ),
        "cell_r": ParagraphStyle(
            "cr",
            parent=ss["Normal"],
            fontSize=8,
            leading=10,
            textColor=INK,
            alignment=TA_RIGHT,
        ),
    }


def _p(text, style):
    return Paragraph(html.escape(str(text)), style)


def _kpi_grid(items, st, cols=4):
    """items: [(label, value, note|None)]"""
    cells = []
    for label, value, note in items:
        block = [_p(label.upper(), st["kpi_label"]), _p(value, st["kpi_value"])]
        if note:
            block.append(Paragraph(note, st["small"]))
        cells.append(block)
    rows = [cells[i : i + cols] for i in range(0, len(cells), cols)]
    for r in rows:
        r.extend([""] * (cols - len(r)))
    t = Table(rows, colWidths=[PAGE_W / cols] * cols)
    t.setStyle(
        TableStyle(
            [
                ("BOX", (0, 0), (-1, -1), 0.5, RULE),
                ("INNERGRID", (0, 0), (-1, -1), 0.5, RULE),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("TOPPADDING", (0, 0), (-1, -1), 6),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 7),
                ("LEFTPADDING", (0, 0), (-1, -1), 7),
            ]
        )
    )
    return t


def _table(
    header,
    rows,
    st,
    widths,
    brand_tint,
    numeric_from=1,
    empty="Nothing recorded.",
):
    if not rows:
        return _p(empty, st["small"])
    data = [
        [
            _p(h, st["cell"]) if i < numeric_from else _p(h, st["cell_r"])
            for i, h in enumerate(header)
        ]
    ]
    for r in rows:
        data.append(
            [
                _p(v, st["cell"]) if i < numeric_from else _p(v, st["cell_r"])
                for i, v in enumerate(r)
            ]
        )
    total_w = sum(widths)
    t = Table(data, colWidths=[w / total_w * PAGE_W for w in widths], repeatRows=1)
    style = [
        ("BACKGROUND", (0, 0), (-1, 0), brand_tint),
        ("LINEBELOW", (0, 0), (-1, 0), 0.75, RULE),
        ("LINEBELOW", (0, 1), (-1, -1), 0.25, RULE),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("TOPPADDING", (0, 0), (-1, -1), 3.5),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 3.5),
    ]
    for i in range(2, len(data), 2):
        style.append(("BACKGROUND", (0, i), (-1, i), ZEBRA))
    t.setStyle(TableStyle(style))
    return t


def _bar_chart(labels, series, names, height=150):
    d = Drawing(PAGE_W, height + 24)
    c = VerticalBarChart()
    c.x, c.y = 36, 22
    c.width, c.height = PAGE_W - 48, height - 10
    c.data = [[float(v or 0) for v in s] for s in series]
    c.categoryAxis.categoryNames = labels
    c.categoryAxis.labels.fontSize = 7
    c.categoryAxis.labels.fontName = "Helvetica"
    c.categoryAxis.labels.fillColor = MUTED
    c.categoryAxis.strokeColor = RULE
    c.valueAxis.labels.fontSize = 7
    c.valueAxis.labels.fontName = "Helvetica"
    c.valueAxis.labels.fillColor = MUTED
    c.valueAxis.strokeColor = RULE
    c.valueAxis.gridStrokeColor = RULE
    c.valueAxis.visibleGrid = True
    c.valueAxis.forceZero = True
    c.valueAxis.labelTextFormat = _compact
    c.barSpacing = 1
    c.groupSpacing = 6
    for i, col in enumerate([SERIES_A, SERIES_B][: len(series)]):
        c.bars[i].fillColor = col
        c.bars[i].strokeColor = None
    d.add(c)
    x = 36
    for name, col in zip(names, [SERIES_A, SERIES_B]):
        d.add(Rect(x, height + 12, 8, 8, fillColor=col, strokeColor=None))
        d.add(
            String(
                x + 12,
                height + 13,
                name,
                fontSize=8,
                fontName="Helvetica",
                fillColor=INK,
            )
        )
        x += 14 + len(name) * 4.6 + 16
    return d


def _compact(v):
    v = float(v)
    for div, suf in ((1e9, "B"), (1e6, "M"), (1e3, "K")):
        if abs(v) >= div:
            return f"{v / div:.1f}{suf}"
    return f"{v:.0f}"


def _is_year(data):
    return data.get("period_kind", "year") == "year"


def _span(data):
    """ "this year" on a yearly report, "in this period" on any other."""
    return "this year" if _is_year(data) else "in this period"


def _range_text(report, generated):
    data = report.data
    so_far = getattr(report, "so_far", False)
    if not data.get("period_label"):  # saved before custom periods
        return "1 Jan – " + (
            f"{generated:%d %b} {report.year} (so far)"
            if so_far
            else f"31 Dec {report.year}"
        )
    start = date.fromisoformat(data["period"]["start"])
    end = date.fromisoformat(data["period"]["end"])
    if so_far:
        end = min(end, generated.date())
    text = f"{start:%d %b %Y}" if start == end else f"{start:%d %b %Y} – {end:%d %b %Y}"
    return text + (" (so far)" if so_far else "")


def _header(report, st, brand):
    org = report.organization
    data = report.data
    logo = _load_logo_flowable(org, size=0.7 * inch)
    generated = report.generated_at or datetime.now()
    text = [
        _p(
            f"{data.get('period_label') or report.year} "
            f"{report.get_report_type_display()}",
            st["title"],
        ),
        _p(
            f"{org.name}  ·  {_range_text(report, generated)}"
            + f"  ·  Generated {generated:%d %b %Y}",
            st["sub"],
        ),
    ]
    if data.get("currency", {}).get("code"):
        text.append(_p(f"All amounts in {data['currency']['code']}.", st["small"]))
    if logo:
        t = Table([[text, logo]], colWidths=[PAGE_W - 0.9 * inch, 0.9 * inch])
    else:
        t = Table([[text]], colWidths=[PAGE_W])
    t.setStyle(
        TableStyle(
            [
                ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                ("LINEBELOW", (0, 0), (-1, -1), 2, brand),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 10),
                ("LEFTPADDING", (0, 0), (-1, -1), 0),
            ]
        )
    )
    return t


def _financial_story(data, st, f, tint):
    s, ch, prev = data["summary"], data["changes"], data["previous"]
    story = [Paragraph("Summary", st["h2"])]
    yr, unit = _span(data), "Day" if data.get("breakdown") == "day" else "Month"
    the = "the year" if _is_year(data) else "the period"
    prev_label = data.get("previous_label") or str(data["year"] - 1)
    cur_label = data.get("period_label") or str(data["year"])

    def vs(key):
        return f"{f.change(ch.get(key))} vs {prev_label}"

    story.append(
        _kpi_grid(
            [
                ("Revenue (invoiced)", f.money(s["revenue"]), vs("revenue")),
                ("Cash collected", f.money(s["collected"]), vs("collected")),
                ("Total expenses", f.money(s["expenses"]), vs("expenses")),
                ("Net profit", f.money(s["profit"]), vs("profit")),
                ("Profit margin", f.pct(s["margin"]), None),
                ("Collection rate", f.pct(s["collection_rate"]), None),
                (
                    "Invoices issued",
                    f.num(s["invoice_count"]),
                    f"Avg {f.money(s['average_invoice'])}",
                ),
                (
                    "Clients still owe",
                    f.money(s["outstanding"]),
                    f"{f.num(s['outstanding_count'])} unpaid invoices",
                ),
                (
                    "You owe others",
                    f.money((data.get("payables") or {}).get("owed_now", 0)),
                    "Payables, when made",
                ),
                ("Bookings", f.num(s["bookings"]), vs("bookings")),
                ("Projects", f.num(s["projects"]), None),
                ("New clients", f.num(s["new_clients"]), None),
                (
                    "Quote win rate",
                    f.pct(data["quotations"]["win_rate"]),
                    f"{data['quotations']['won']} of {data['quotations']['sent']} won",
                ),
            ],
            st,
        )
    )

    others = data.get("other_currencies") or []
    if others:
        # Shown in their own currency: never converted or added to the
        # totals above. Codes, not symbols, so every currency prints.
        def _in(code, v):
            return f"{code} {float(v or 0):,.2f}"

        story.append(Spacer(1, 6))
        story.append(Paragraph("Invoiced in other currencies", st["h2"]))
        story.append(
            _p(
                "Not included in the figures above: they are in another "
                "currency and are not converted.",
                st["small"],
            )
        )
        story.append(Spacer(1, 4))
        story.append(
            _table(
                ["Currency", "Invoices", "Invoiced", "Collected", "Clients still owe"],
                [
                    [
                        o["code"],
                        str(o["invoice_count"]),
                        _in(o["code"], o["revenue"]),
                        _in(o["code"], o["collected"]),
                        _in(o["code"], o["outstanding"]),
                    ]
                    for o in others
                ],
                st,
                [1, 1, 2, 2, 2],
                tint,
            )
        )
        story.append(Spacer(1, 10))

    h = data["highlights"]
    notes = []
    if h.get("best_revenue_month"):
        notes.append(
            f"Best revenue {unit.lower()}: <b>{h['best_revenue_month']['label']}</b> ({f.money(h['best_revenue_month']['revenue'])})."
        )
    if h.get("best_profit_month"):
        notes.append(
            f"Most profitable {unit.lower()}: <b>{h['best_profit_month']['label']}</b> ({f.money(h['best_profit_month']['profit'])})."
        )
    if h.get("loss_months"):
        notes.append(f"{unit}s with a loss: {', '.join(h['loss_months'])}.")
    if notes:
        story += [Spacer(1, 6), Paragraph(" ".join(notes), st["body"])]

    story.append(
        Paragraph(
            f"{'Daily' if unit == 'Day' else 'Monthly'} revenue and expenses",
            st["h2"],
        )
    )
    m = data["monthly"]
    story.append(
        _bar_chart(
            [x["label"] for x in m],
            [[x["revenue"] for x in m], [x["expenses"] for x in m]],
            ["Revenue", "Expenses"],
        )
    )
    rows = [
        [
            x["label"],
            f.money(x["revenue"]),
            f.money(x["collected"]),
            f.money(x["expenses"]),
            f.money(x["profit"]),
        ]
        for x in m
    ]
    rows.append(
        [
            "Total",
            f.money(s["revenue"]),
            f.money(s["collected"]),
            f.money(s["expenses"]),
            f.money(s["profit"]),
        ]
    )
    story.append(
        _table(
            [unit, "Revenue", "Collected", "Expenses", "Profit"],
            rows,
            st,
            [1.2, 2, 2, 2, 2],
            tint,
        )
    )

    if data["quarterly"]:
        story.append(Paragraph("Quarterly summary", st["h2"]))
        story.append(
            _table(
                ["Quarter", "Revenue", "Collected", "Expenses", "Profit"],
                [
                    [
                        q["quarter"],
                        f.money(q["revenue"]),
                        f.money(q["collected"]),
                        f.money(q["expenses"]),
                        f.money(q["profit"]),
                    ]
                    for q in data["quarterly"]
                ],
                st,
                [1.2, 2, 2, 2, 2],
                tint,
            )
        )

    story.append(
        Paragraph(
            (
                f"Year on year ({prev_label} vs {cur_label})"
                if _is_year(data)
                else f"Compared with {prev_label}"
            ),
            st["h2"],
        )
    )
    story.append(
        _table(
            ["Metric", prev_label, cur_label, "Change"],
            [
                [
                    "Revenue",
                    f.money(prev["revenue"]),
                    f.money(s["revenue"]),
                    f.change(ch["revenue"]),
                ],
                [
                    "Cash collected",
                    f.money(prev["collected"]),
                    f.money(s["collected"]),
                    f.change(ch["collected"]),
                ],
                [
                    "Expenses",
                    f.money(prev["expenses"]),
                    f.money(s["expenses"]),
                    f.change(ch["expenses"]),
                ],
                [
                    "Net profit",
                    f.money(prev["profit"]),
                    f.money(s["profit"]),
                    f.change(ch["profit"]),
                ],
                [
                    "Bookings",
                    f.num(prev["bookings"]),
                    f.num(s["bookings"]),
                    f.change(ch["bookings"]),
                ],
            ],
            st,
            [2, 2, 2, 1.3],
            tint,
        )
    )

    story.append(Paragraph("Expenses", st["h2"]))
    story.append(
        _table(
            ["Category", "Amount", "Share"],
            [
                [c["label"], f.money(c["amount"]), f.pct(c["share"])]
                for c in data["expense_categories"]
            ],
            st,
            [3, 2, 1.2],
            tint,
        )
    )
    story.append(Spacer(1, 8))
    story.append(
        _table(
            ["Largest expenses", "Charged to", "Date", "Amount"],
            [
                [e["name"], e["source"], e["date"], f.money(e["amount"])]
                for e in data["top_expenses"]
            ],
            st,
            [3, 2.2, 1.3, 1.6],
            tint,
            numeric_from=3,
        )
    )

    story.append(Paragraph("Top clients", st["h2"]))
    story.append(
        _table(
            ["Client", "Invoices", "Billed", "Paid", "Outstanding", "Share"],
            [
                [
                    c["name"],
                    f.num(c["invoices"]),
                    f.money(c["billed"]),
                    f.money(c["paid"]),
                    f.money(c["outstanding"]),
                    f.pct(c["share"]),
                ]
                for c in data["top_clients"]
            ],
            st,
            [3, 1, 2, 2, 2, 1],
            tint,
        )
    )

    story.append(Paragraph("Top vendors by spend", st["h2"]))
    story.append(
        _table(
            ["Vendor", "Service", "Projects", "Spend"],
            [
                [
                    v["name"],
                    v["service"] or "",
                    f.num(v["projects"]),
                    f.money(v["spend"]),
                ]
                for v in data["top_vendors"]
            ],
            st,
            [3, 2.4, 1, 2],
            tint,
            numeric_from=2,
        )
    )

    story.append(Paragraph(f"Projects ({data['project_count']})", st["h2"]))
    story.append(
        _table(
            ["Project", "Revenue", "Expenses", "Profit", "Margin"],
            [
                [
                    x["name"],
                    f.money(x["revenue"]),
                    f.money(x["expenses"]),
                    f.money(x["profit"]),
                    f.pct(x["margin"]),
                ]
                for x in data["projects"]
            ],
            st,
            [3.2, 2, 2, 2, 1],
            tint,
        )
    )
    if data["project_count"] > len(data["projects"]):
        story.append(
            _p(
                f"Showing the top {len(data['projects'])} projects by profit.",
                st["small"],
            )
        )

    story.append(Paragraph("Invoices by status", st["h2"]))
    story.append(
        _table(
            ["Status", "Count", "Amount"],
            [
                [
                    i["status"].replace("_", " ").title(),
                    f.num(i["count"]),
                    f.money(i["amount"]),
                ]
                for i in data["invoice_status"]
            ],
            st,
            [3, 1, 2],
            tint,
        )
    )
    pay = data.get("payables")
    if pay:
        story.append(Paragraph("What the business owes", st["h2"]))
        story.append(
            _kpi_grid(
                [
                    (f"New debts {yr}", f.money(pay["new_debts"]), None),
                    (f"Repaid {yr}", f.money(pay["repaid"]), None),
                    (
                        "Still owed",
                        f.money(pay["owed_now"]),
                        "When the report was made",
                    ),
                ],
                st,
            )
        )
        if pay["top_creditors"]:
            story.append(Spacer(1, 6))
            story.append(
                _table(
                    ["Owed to", "Still owed"],
                    [
                        [c["name"], f.money(c["outstanding"])]
                        for c in pay["top_creditors"]
                    ],
                    st,
                    [3, 1],
                    tint,
                )
            )
        story.append(Spacer(1, 10))

    q = data["quotations"]
    story.append(Paragraph("Quotations", st["h2"]))
    story.append(
        _kpi_grid(
            [
                ("Sent", f.num(q["sent"]), None),
                ("Won", f.num(q["won"]), None),
                ("Value quoted", f.money(q["value_sent"]), None),
                ("Value won", f.money(q["value_won"]), None),
            ],
            st,
        )
    )
    story.append(Spacer(1, 10))
    story.append(
        _p(
            f"Revenue is the total of invoices issued in {the} (issued, partially paid or paid). "
            f"Cash collected is completed payments received in {the}. Outstanding is what was still "
            f"unpaid on {the}'s invoices when the report was generated.",
            st["small"],
        )
    )
    return story


def _inventory_story(data, st, f, tint):
    yr, unit = _span(data), "Day" if data.get("breakdown") == "day" else "Month"
    the = "the year" if _is_year(data) else "the period"
    s = data["summary"]
    story = [Paragraph("Summary", st["h2"])]
    story.append(
        _kpi_grid(
            [
                ("Inventory value (cost)", f.money(s["inventory_value"]), None),
                (
                    "Total quantity",
                    f.num(s["total_quantity"]),
                    f"{f.num(s['unit_records'])} unit records",
                ),
                (
                    "Products",
                    f.num(s["products"]),
                    f"{f.num(s['active_products'])} active · {f.num(s['categories'])} categories",
                ),
                (
                    "Damaged",
                    f.num(s["quantity_damaged"]),
                    f"{f.pct(s['damage_rate'])} of stock",
                ),
                ("Bookings", f.num(s["bookings"]), None),
                (
                    "Items rented out",
                    f.num(s["items_rented"]),
                    f"{f.num(s['products_rented'])} products",
                ),
                (
                    "Rental revenue",
                    f.money(s["rental_revenue"]),
                    f"{f.pct(s['return_on_cost'])} of inventory cost",
                ),
                (
                    f"Added {yr}",
                    f.num(s["added_quantity"]),
                    f.money(s["added_value"]),
                ),
                (
                    "Idle products",
                    f.num(s["idle_products"]),
                    f"{f.money(s['idle_value'])} tied up",
                ),
                ("Damaged on return", f.num(s["damaged_returns"]), None),
                ("Good condition", f.num(s["quantity_good"]), None),
                ("Available now", f.num(s["quantity_available"]), None),
            ],
            st,
        )
    )
    story.append(Spacer(1, 4))
    story.append(
        _p(
            "Stock figures are as at the date the report was generated; "
            f"activity figures cover {the}.",
            st["small"],
        )
    )

    story.append(
        Paragraph(
            f"{'Daily' if unit == 'Day' else 'Monthly'} rental activity", st["h2"]
        )
    )
    m = data["monthly"]
    story.append(
        _bar_chart([x["label"] for x in m], [[x["items"] for x in m]], ["Items rented"])
    )
    story.append(
        _table(
            [unit, "Bookings", "Items rented", "Rental revenue"],
            [
                [
                    x["label"],
                    f.num(x["bookings"]),
                    f.num(x["items"]),
                    f.money(x["revenue"]),
                ]
                for x in m
            ],
            st,
            [1.5, 1.5, 1.5, 2],
            tint,
        )
    )

    story.append(Paragraph("Stock by category", st["h2"]))
    story.append(
        _table(
            ["Category", "Products", "Quantity", "Good", "Damaged", "Value"],
            [
                [
                    c["name"],
                    f.num(c["products"]),
                    f.num(c["quantity"]),
                    f.num(c["good"]),
                    f.num(c["damaged"]),
                    f.money(c["value"]),
                ]
                for c in data["categories"]
            ],
            st,
            [3, 1, 1, 1, 1, 2],
            tint,
        )
    )

    story.append(Paragraph("Top products by rental revenue", st["h2"]))
    story.append(
        _table(
            ["Product", "Bookings", "Qty rented", "Revenue", "Cost value", "Return"],
            [
                [
                    x["name"],
                    f.num(x["bookings"]),
                    f.num(x["quantity"]),
                    f.money(x["revenue"]),
                    f.money(x["value"]),
                    f.pct(x["return_on_cost"]),
                ]
                for x in data["top_by_revenue"]
            ],
            st,
            [3, 1, 1, 2, 2, 1],
            tint,
        )
    )
    story.append(Paragraph("Most frequently booked", st["h2"]))
    story.append(
        _table(
            ["Product", "Category", "Bookings", "Qty rented"],
            [
                [x["name"], x["category"], f.num(x["bookings"]), f.num(x["quantity"])]
                for x in data["top_by_bookings"]
            ],
            st,
            [3, 2, 1, 1],
            tint,
            numeric_from=2,
        )
    )
    story.append(Paragraph(f"Idle stock (never booked {yr})", st["h2"]))
    story.append(
        _table(
            ["Product", "Category", "Stock", "Cost value"],
            [
                [x["name"], x["category"], f.num(x["stock"]), f.money(x["value"])]
                for x in data["idle_products"]
            ],
            st,
            [3, 2, 1, 2],
            tint,
            numeric_from=2,
            empty="Every active product was booked at least once.",
        )
    )
    story.append(Paragraph(f"Stock added {yr}", st["h2"]))
    story.append(
        _table(
            ["Product", "Quantity", "Cost value"],
            [
                [x["name"], f.num(x["quantity"]), f.money(x["value"])]
                for x in data["additions"]
            ],
            st,
            [3, 1, 2],
            tint,
        )
    )

    c = data["condition"]
    story.append(Paragraph("Condition and handover checks", st["h2"]))
    story.append(
        _kpi_grid(
            [
                (
                    "Checks done",
                    f.num(c["checks"]),
                    f"{f.num(c['check_outs'])} out · {f.num(c['check_ins'])} in",
                ),
                ("With issues", f.num(c["with_issues"]), None),
                ("Incomplete returns", f.num(c["incomplete"]), None),
                ("Still unresolved", f.num(c["unresolved"]), None),
            ],
            st,
        )
    )
    story.append(Spacer(1, 8))
    story.append(
        _table(
            ["Damaged on return", "Quantity"],
            [[x["name"], f.num(x["quantity"])] for x in c["damaged_returns"]],
            st,
            [4, 1],
            tint,
            empty=f"No damaged returns recorded {yr}.",
        )
    )
    story.append(Spacer(1, 8))
    story.append(
        _table(
            ["Accessory losses", "Missing", "Damaged"],
            [
                [x["name"], f.num(x["missing"]), f.num(x["damaged"])]
                for x in c["accessory_losses"]
            ],
            st,
            [4, 1, 1],
            tint,
            empty=f"No missing or damaged accessories recorded {yr}.",
        )
    )
    return story


def generate_annual_report_pdf(report):
    buf = io.BytesIO()
    brand, tint, _ = _brand_colors(report.organization)
    st = _styles(brand)
    f = _Fmt(report.data.get("currency"))
    doc = SimpleDocTemplate(
        buf,
        pagesize=A4,
        leftMargin=18 * mm,
        rightMargin=18 * mm,
        topMargin=16 * mm,
        bottomMargin=16 * mm,
        title=f"{report.organization.name} – {report.title}",
    )
    story = [_header(report, st, brand)]
    if report.report_type == "financial":
        story += _financial_story(report.data, st, f, tint)
    else:
        story += _inventory_story(report.data, st, f, tint)

    def footer(canvas, d):
        canvas.saveState()
        canvas.setFont("Helvetica", 7.5)
        canvas.setFillColor(MUTED)
        canvas.drawString(
            18 * mm, 9 * mm, f"{report.organization.name} · {report.title}"
        )
        canvas.drawRightString(A4[0] - 18 * mm, 9 * mm, f"Page {d.page} · NeoOps")
        canvas.restoreState()

    doc.build(story, onFirstPage=footer, onLaterPages=footer)
    return buf.getvalue()


def pdf_filename(report):
    safe = "".join(
        ch if ch.isalnum() else "-" for ch in report.organization.name
    ).strip("-")
    label = report.data.get("period_label") or str(report.year)
    label = "".join(ch if ch.isalnum() else "-" for ch in label).strip("-")
    while "--" in label:
        label = label.replace("--", "-")
    return f"{safe}-{label}-{report.report_type}-report.pdf"
