# Arquivos de exemplo da extração (#249)

Arquivos reais, escritos por editores, para os testes de `tests/extract.rs` e `tests/telemetry.rs`. Não edite à mão: gere de novo.

| Arquivo | De onde vem |
| --- | --- |
| `plan.docx` | `plan.html` convertido pelo LibreOffice 24: `soffice --headless --infilter="HTML (StarWriter)" --convert-to 'docx:MS Word 2007 XML' plan.html` (estilos com id em português, como num Word brasileiro) |
| `plan.pdf` | `plan.docx` convertido: `soffice --headless --convert-to pdf plan.docx` |
| `canary.pdf` | `canary.html` convertido: `soffice --headless --infilter="HTML (StarWriter)" --convert-to pdf canary.html` |
| `image-only.pdf` | um PNG de 40×40 px de uma cor convertido: `soffice --headless --convert-to pdf scan.png`; só imagem, sem texto |
| `slides.pptx` | python-pptx 1.0, sobre o modelo padrão do PowerPoint, pelo programa abaixo |

```python
import sys
from pptx import Presentation
p = Presentation()
s = p.slides.add_slide(p.slide_layouts[1])
s.shapes.title.text = "Roadmap review"
s.placeholders[1].text = "The pilot starts in Recife with twelve stores.\nBudget approved by the board."
s = p.slides.add_slide(p.slide_layouts[1])
s.shapes.title.text = "Risks"
s.placeholders[1].text = "The turquoise lighthouse supplier may be late."
s = p.slides.add_slide(p.slide_layouts[6])  # blank: a slide without a title
tb = s.shapes.add_textbox(0, 0, 100, 100)
tb.text_frame.text = "Contact: Ingrid Valtersen & team"
p.save(sys.argv[1])
```

O LibreOffice não serviu para o PPTX: ele exporta os títulos como caixas de texto, sem o marcador de título que o PowerPoint grava.
