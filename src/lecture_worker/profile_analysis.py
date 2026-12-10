"""Analyze lecture evidence and combine reviewed PDF sections."""
from io import BytesIO

from src.lecture_tutor.analyze_lecture import analyze_lecture
from src.lecture_tutor.validate_lecture import validate_lecture_profile

from src.lecture_tutor.source_parts import AUDIO, MATERIAL, VIDEO

from .lecture_source import AUDIO_EXTENSIONS, MAX_IMAGE_BYTES, VIDEO_EXTENSIONS

PDF_PAGES_PER_SECTION = 24
MAX_PDF_SECTION_BYTES = MAX_IMAGE_BYTES


def pdf_sections(reader, start, stop):
    from pypdf import PdfWriter

    writer = PdfWriter()
    for index in range(start, stop):
        writer.add_page(reader.pages[index])
    buffer = BytesIO()
    writer.write(buffer)
    if buffer.tell() <= MAX_PDF_SECTION_BYTES:
        yield start, stop, buffer.getvalue()
        return
    buffer.close()
    if stop - start == 1:
        raise ValueError(f"PDF {start + 1}페이지가 분석 한도인 10 MiB를 초과합니다. 해당 페이지를 압축해 주세요.")
    middle = (start + stop) // 2
    yield from pdf_sections(reader, start, middle)
    yield from pdf_sections(reader, middle, stop)


def analyze_section(root, lecture_id, transcript, evidence, source_type, label=None):
    draft = root / "profile.draft.json"
    print(f"강의 프로필 생성 및 수학 검토: {label or lecture_id}", flush=True)
    analyze_lecture(transcript, evidence, lecture_id, draft, source_context=label, source_type=source_type)
    profile, report = validate_lecture_profile(
        draft, transcript, evidence, root / "profile.json", root / "validation.json",
        source_context=label, source_type=source_type,
    )
    return profile, {key: report[key] for key in ("relation_reviews", "global_notes")}


def merge_pdf_profile(merged, section):
    for key in ("core_concepts", "lecture_examples", "notation_and_graph_conventions", "uncertainties"):
        merged[key] = list(dict.fromkeys([*merged[key], *section[key]]))
    for relation in section["relations"]:
        match = next((
            existing for existing in merged["relations"]
            if all(existing[key] == relation[key] for key in (
                "name", "statement", "applicability_conditions", "use_steps", "cautions"
            ))
        ), None)
        if match is None:
            merged["relations"].append(relation)
        else:
            match["evidence"] = list(dict.fromkeys([*match["evidence"], *relation["evidence"]]))


def analyze_lecture_source(root, lecture, transcript, evidence):
    lecture_id = lecture["lecture_id"]
    mime = lecture.get("mime_type") or "video/mp4"
    if mime != "application/pdf":
        source_type = VIDEO if mime in VIDEO_EXTENSIONS else AUDIO if mime in AUDIO_EXTENSIONS else MATERIAL
        return analyze_section(root, lecture_id, transcript, evidence, source_type)

    from pypdf import PdfReader

    source = evidence / "source.pdf"
    with source.open("rb") as stream:
        reader = PdfReader(stream)
        if reader.is_encrypted:
            raise ValueError("암호가 설정된 PDF는 잠금을 해제한 뒤 다시 올려 주세요.")
        page_count = len(reader.pages)
        if not page_count:
            raise ValueError("PDF에 분석할 페이지가 없습니다.")
        if page_count <= PDF_PAGES_PER_SECTION and source.stat().st_size <= MAX_PDF_SECTION_BYTES:
            return analyze_section(root, lecture_id, transcript, evidence, MATERIAL, f"업로드 PDF 1~{page_count}페이지")

        merged = None
        scopes = []
        report = {"relation_reviews": [], "global_notes": []}
        for first in range(0, page_count, PDF_PAGES_PER_SECTION):
            stop = min(first + PDF_PAGES_PER_SECTION, page_count)
            for start, end, data in pdf_sections(reader, first, stop):
                label = f"이 분할본의 첫 페이지는 업로드 PDF {start + 1}페이지이며 범위는 {start + 1}~{end}페이지"
                section_root = root / f"pages-{start + 1}-{end}"
                section_evidence = section_root / "evidence"
                section_evidence.mkdir(parents=True)
                (section_evidence / f"pages-{start + 1}-{end}.pdf").write_bytes(data)
                profile, review = analyze_section(section_root, lecture_id, transcript, section_evidence, MATERIAL, label)
                if profile["scope"]:
                    scopes.append(profile["scope"])
                if merged is None:
                    merged = profile
                    merged["topic"] = lecture.get("title") or merged["topic"]
                else:
                    merge_pdf_profile(merged, profile)
                report["relation_reviews"].extend(review["relation_reviews"])
                report["global_notes"].extend(f"{label} · {note}" for note in review["global_notes"])
        merged["scope"] = " / ".join(dict.fromkeys(scopes)) or f"업로드 PDF 전체 1~{page_count}페이지"
        return merged, report
