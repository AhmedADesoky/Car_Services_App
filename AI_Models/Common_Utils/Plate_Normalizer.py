"""Kuwaiti licence-plate text rules (launch market: Kuwait).

A Kuwaiti private plate carries a CODE (1-2 digits) and a NUMBER (up to 5 digits), printed in English digits,
in one of two layouts (see Kuwait_Plate_Layout.py): long "10-14996" or standard (code on top, number below).

Display form : "10-14996"
Normalised   : "10-14996"   (key used for matching and UNIQUE(tenant_id, plate_normalized))

Typed input may use Arabic-Indic digits ("١٠ ١٤٩٩٦"); they are converted. The plate reader outputs "code-number"
in that order, so parse(text, ordered=True) keeps the first group as the code.
The exact code ranges per plate type must be confirmed against current MOI rules in Phase 0.
"""
from __future__ import annotations

import re
from typing import Optional, Tuple

ARABIC_INDIC_DIGITS = "٠١٢٣٤٥٦٧٨٩"
EASTERN_DIGITS = "۰۱۲۳۴۵۶۷۸۹"   # Persian forms sometimes produced by OCR
LATIN_DIGITS = "0123456789"
READER_VOCAB = LATIN_DIGITS + "-"   # what the line reader can output (plus the CTC blank)

CODE_MAX_DIGITS = 2
NUMBER_MAX_DIGITS = 5


def to_western_digits(text: str) -> str:
    table = {ord(a): str(i) for i, a in enumerate(ARABIC_INDIC_DIGITS)}
    table.update({ord(a): str(i) for i, a in enumerate(EASTERN_DIGITS)})
    return text.translate(table)


def to_arabic_digits(text: str) -> str:
    return "".join(ARABIC_INDIC_DIGITS[int(c)] if c.isdigit() else c for c in to_western_digits(text))


def parse(text: str, ordered: bool = False) -> Optional[Tuple[str, str]]:
    """Any OCR / typed plate -> (code, number). Accepts "12 34567", "12-34567", "12/34567", "١٢ ٣٤٥٦٧".
    ordered=True (reader output): the first group is the code."""
    groups = re.findall(r"\d+", to_western_digits(text))
    if len(groups) == 2:
        a, b = groups
        # the code is the short group; on the plate it sits left of the number
        code, number = (a, b) if ordered or len(a) <= len(b) else (b, a)
    elif len(groups) == 1 and len(groups[0]) > NUMBER_MAX_DIGITS:
        # typed without a separator, e.g. "1234567" -> code "12", number "34567"
        joined = groups[0]
        code, number = joined[: len(joined) - NUMBER_MAX_DIGITS], joined[-NUMBER_MAX_DIGITS:]
    else:
        return None
    return (code.lstrip("0") or "0", number) if is_valid(code, number) else None


def is_valid(code: str, number: str) -> bool:
    return (re.fullmatch(rf"\d{{1,{CODE_MAX_DIGITS}}}", code) is not None and 1 <= int(code) <= 99
            and re.fullmatch(rf"\d{{1,{NUMBER_MAX_DIGITS}}}", number) is not None and int(number) > 0)


def normalize(text: str) -> str:
    """Matching key "CODE-NUMBER", or "" when the text is not a valid Kuwaiti plate."""
    parsed = parse(text)
    return f"{parsed[0]}-{parsed[1]}" if parsed else ""


def parse_reader(text: str) -> Optional[Tuple[str, str, float]]:
    """Line-reader output -> (code, number, confidence factor) or None.
    The reader always prints "code-number" (dash printed on long plates, separator bar on standard ones), so a read
    without that shape is the wrong layout, never a plate. A 3-digit code means the edge of the KUWAIT label was read
    as a digit: the first digit is dropped and the confidence is lowered (0.8)."""
    m = re.match(r"^(\d{1,3})-(\d{1,5})$", text or "")
    if not m:
        return None
    code, number, factor = m.group(1), m.group(2), 1.0
    if len(code) == 3:
        code, factor = code[1:], 0.8
    code = code.lstrip("0") or "0"
    return (code, number, factor) if is_valid(code, number) else None


def display_form(code: str, number: str) -> str:
    """As printed on the plate."""
    return f"{code}-{number}"


if __name__ == "__main__":
    assert normalize("12 34567") == "12-34567"
    assert normalize("١٢ ٣٤٥٦٧") == "12-34567"
    assert normalize("12/34567") == "12-34567"
    assert normalize("34567 12") == "12-34567"
    assert normalize("1234567") == "12-34567"
    assert normalize("abc") == ""
    assert parse("10-12191", ordered=True) == ("10", "12191")
    assert display_form("1", "43985") == "1-43985"
    assert parse_reader("510-55768") == ("10", "55768", 0.8) and parse_reader("664660") is None
    print("Plate_Normalizer self-test OK")
