"""Where a new business signed up from (the Organizations page's "Source").

Sign-up links carry ?ref= (or utm_source), e.g. /register?ref=ig. Short
and common spellings are folded into one name so IG, insta and instagram
count together. With no link tag, the site that sent them is used when it
is a known one; otherwise the source is "direct"."""

import re
from urllib.parse import urlparse

SOURCES = {
    "instagram": ("instagram", "ig", "insta"),
    "x": ("x", "twitter", "tw", "t.co"),
    "whatsapp": ("whatsapp", "wa", "wa.me"),
    "facebook": ("facebook", "fb", "meta"),
    "linkedin": ("linkedin", "li", "lnkd.in"),
    "tiktok": ("tiktok", "tt"),
    "youtube": ("youtube", "yt", "youtu.be"),
    "telegram": ("telegram", "tg", "t.me"),
    "google": ("google",),
    "email": ("email", "newsletter", "mail"),
}
ALIASES = {a: name for name, aliases in SOURCES.items() for a in aliases}
LABELS = {
    "instagram": "Instagram",
    "x": "X (Twitter)",
    "whatsapp": "WhatsApp",
    "facebook": "Facebook",
    "linkedin": "LinkedIn",
    "tiktok": "TikTok",
    "youtube": "YouTube",
    "telegram": "Telegram",
    "google": "Google",
    "email": "Email",
    "direct": "Direct",
}


def _from_host(host):
    host = (host or "").lower().removeprefix("www.").removeprefix("m.")
    if host in ALIASES:
        return ALIASES[host]
    for name, aliases in SOURCES.items():
        for a in aliases:
            if "." not in a and (host == f"{a}.com" or host.startswith(f"{a}.")):
                return name
        if host.endswith(f".{name}.com") or host.startswith(f"{name}."):
            return name
    if host in ("l.instagram.com",):
        return "instagram"
    if host in ("lm.facebook.com", "l.facebook.com"):
        return "facebook"
    return ""


def clean(source, referrer="", own_host=""):
    """The source name to store: a known one, the link's own tag (tidied),
    the site that sent them, or "direct"."""
    tag = re.sub(r"[^a-z0-9._-]", "", (source or "").strip().lower())[:50]
    if tag:
        return ALIASES.get(tag, tag)
    host = urlparse(referrer or "").hostname or ""
    if host and host != own_host:
        return _from_host(host) or host.removeprefix("www.")[:50]
    return "direct"


def referrer_host(referrer):
    return (urlparse(referrer or "").hostname or "")[:255]
