from pathlib import Path
from runpy import run_path


def test_issam_catalog_decodes_html_entities_in_csv_fields():
    script = Path(__file__).resolve().parents[3] / "tools" / "scrape_issam.py"
    parse_page = run_path(str(script))["parse_page"]
    rows = parse_page("""
        <div class="product-card__info">
          <button data-codigo-produto="123" data-id-produto="7891234567890"
                  data-nome="Jogo Pão &amp; Caf&#233;" data-preco="0.00"
                  data-departamento="Casa &amp; Cozinha"></button>
          Embalagem: 1&nbsp;un.<br>Caixa Com: 12 &amp; 24<br>
        </div>
    """)
    assert len(rows) == 1
    assert rows[0]["nome"] == "Jogo Pão & Café"
    assert rows[0]["departamento"] == "Casa & Cozinha"
    assert rows[0]["embalagem"] == "1\N{NO-BREAK SPACE}un. / cx 12 & 24"
