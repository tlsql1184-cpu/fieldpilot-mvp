#!/usr/bin/env python3
"""Capture Devpost-ready screenshots plus the sample PDF/JSON report from the
FieldPilot MVP.

Usage:
    python3 tools/capture_screenshots.py

Requirements: Python 3 + Playwright with Chromium (`pip install playwright &&
playwright install chromium`).  Runs against file:// URLs — no server needed.
"""
import pathlib

from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "screenshots"
OUT.mkdir(exist_ok=True)


def url(rel: str) -> str:
    return (ROOT / rel).resolve().as_uri()


def main() -> None:
    errors = []
    with sync_playwright() as p:
        browser = p.chromium.launch()

        # ---------- desktop flow ----------
        ctx = browser.new_context(
            viewport={"width": 1440, "height": 940},
            device_scale_factor=2,
            accept_downloads=True,
            locale="ko-KR",
        )
        page = ctx.new_page()
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(url("index.html"))
        page.wait_for_timeout(300)

        # 01 — Intake: sample A loaded + tasks extracted (not yet confirmed)
        page.click('.chip[data-sample="A"]')
        page.wait_for_timeout(600)
        page.screenshot(path=str(OUT / "01-intake.png"))

        # 02 — Plan: confirm all, compute, let the toast fade
        page.click("#btnConfirmAll")
        page.wait_for_timeout(3500)
        page.click("#btnGoPlan")
        page.wait_for_timeout(450)
        page.screenshot(path=str(OUT / "02-plan.png"), full_page=True)

        # 03 — Live re-plan: done → queue (+20) → closed counter
        page.click("#btnStartLive")
        page.wait_for_timeout(300)
        page.click('#liveCurrent [data-live="done"]')
        page.wait_for_timeout(160)
        page.click('#liveCurrent [data-live="queue"]')
        page.wait_for_timeout(160)
        page.click('#liveCurrent [data-live="closed"]')
        page.wait_for_timeout(300)
        page.screenshot(path=str(OUT / "03-replan.png"), full_page=True)

        # finish the day (all remaining stops → 정상 처리)
        for _ in range(10):
            if page.locator("#liveCurrent .done-card").count():
                break
            page.click('#liveCurrent [data-live="done"]')
            page.wait_for_timeout(140)
        assert page.locator("#liveCurrent .done-card").count(), "live flow did not reach the done card"

        # 04 — Report
        page.click('#liveCurrent [data-go="report"]')
        page.wait_for_timeout(500)
        page.screenshot(path=str(OUT / "04-report.png"), full_page=True)

        # JSON export (download)
        with page.expect_download() as dl_info:
            page.click("#btnExportJson")
        dl_info.value.save_as(str(OUT / "FieldPilot_Report_Sample.json"))
        page.wait_for_timeout(300)

        # PDF through the print stylesheet
        page.emulate_media(media="print")
        page.pdf(
            path=str(OUT / "FieldPilot_Visit_Report_Sample.pdf"),
            format="A4",
            print_background=True,
            margin={"top": "10mm", "bottom": "10mm", "left": "8mm", "right": "8mm"},
        )
        page.emulate_media(media="screen")

        # ---------- mobile ----------
        mctx = browser.new_context(
            viewport={"width": 390, "height": 844},
            device_scale_factor=2,
            locale="ko-KR",
        )
        mp = mctx.new_page()
        mp.goto(url("index.html"))
        mp.wait_for_timeout(300)
        mp.click('.chip[data-sample="A"]')
        mp.wait_for_timeout(600)
        mp.screenshot(path=str(OUT / "05-mobile-intake.png"))
        mp.click("#btnConfirmAll")
        mp.wait_for_timeout(200)
        mp.click("#btnGoPlan")
        mp.wait_for_timeout(450)
        mp.screenshot(path=str(OUT / "05-mobile-plan.png"), full_page=True)

        # ---------- test suite page ----------
        tp = ctx.new_page()
        tp.set_viewport_size({"width": 1200, "height": 900})
        tp.goto(url("test/tests.html"))
        tp.wait_for_timeout(700)
        tp.screenshot(path=str(OUT / "06-tests.png"), full_page=True)
        res = tp.evaluate(
            "window.__TEST_RESULTS ? {pass: window.__TEST_RESULTS.pass, total: window.__TEST_RESULTS.total, "
            "fails: window.__TEST_RESULTS.results.filter(r => !r.ok)} : null"
        )
        print("tests:", res)
        print("page errors:", errors)
        browser.close()


if __name__ == "__main__":
    main()
