from __future__ import annotations

from pathlib import Path

from docsearch.catalog import Catalog


def make_share(root: Path) -> None:
    (root / "Qualite" / "CRS").mkdir(parents=True)
    (root / "Qualite" / "CRS" / "Rapport_définitif_abioCALIB.pdf").write_bytes(b"%PDF-1.4\n")
    (root / "Qualite" / "PRS").mkdir(parents=True)
    (root / "Qualite" / "PRS" / "Plan_de_validation.docx").write_bytes(b"PK\x03\x04")
    (root / "Archives" / "__Old").mkdir(parents=True)
    (root / "Archives" / "__Old" / "vieux_rapport.pdf").write_bytes(b"%PDF-1.4\n")
    (root / "Serveurs").mkdir()
    (root / "Serveurs" / "Inventaire_Linux.xlsx").write_bytes(b"PK\x03\x04")


CONFIG = {"exclude_dirs": ["__old"], "threads": 4, "include_exts": []}


def test_scan_counts_and_exclusions(tmp_path: Path) -> None:
    share = tmp_path / "share"
    make_share(share)
    catalog = Catalog(tmp_path / "index.db")
    result = catalog.scan([str(share)], CONFIG)

    assert result["files"] == 3
    assert result["gone"] == 0
    assert result["excluded"] >= 1
    stats = catalog.stats()
    assert stats["files"] == 3
    assert stats["last_scan"]
    assert stats["roots"] == [str(share)]


def test_search_is_accent_and_case_insensitive(tmp_path: Path) -> None:
    share = tmp_path / "share"
    make_share(share)
    catalog = Catalog(tmp_path / "index.db")
    catalog.scan([str(share)], CONFIG)

    result = catalog.search("DEFINITIF")
    assert [f["name"] for f in result["files"]] == ["Rapport_définitif_abioCALIB.pdf"]
    assert result["ms"] >= 0

    prefix = catalog.search("calib")
    assert prefix["files"], "la recherche par préfixe doit trouver abioCALIB"


def test_filters_sort_and_folders(tmp_path: Path) -> None:
    share = tmp_path / "share"
    make_share(share)
    catalog = Catalog(tmp_path / "index.db")
    catalog.scan([str(share)], CONFIG)

    pdfs = catalog.search("", groups=["pdf"])
    assert len(pdfs["files"]) == 1
    assert pdfs["files"][0]["ext"] == ".pdf"

    by_name = catalog.search("", sort="name")
    names = [f["name"] for f in by_name["files"]]
    assert names == sorted(names, key=str.lower)

    folders = catalog.search("Qualite")
    assert any(f["name"] == "Qualite" for f in folders["folders"])


def test_incremental_scan_and_deletion(tmp_path: Path) -> None:
    share = tmp_path / "share"
    make_share(share)
    catalog = Catalog(tmp_path / "index.db")
    catalog.scan([str(share)], CONFIG)

    second = catalog.scan([str(share)], CONFIG)
    assert second["added"] == 0
    assert second["files"] == 3

    (share / "Serveurs" / "Inventaire_Linux.xlsx").unlink()
    third = catalog.scan([str(share)], CONFIG)
    assert third["files"] == 2
    assert third["gone"] == 1
    assert catalog.search("Inventaire")["files"] == []


def test_cancelled_scan_keeps_index(tmp_path: Path) -> None:
    share = tmp_path / "share"
    make_share(share)
    catalog = Catalog(tmp_path / "index.db")
    catalog.scan([str(share)], CONFIG)

    import threading

    cancel = threading.Event()
    cancel.set()
    result = catalog.scan([str(share)], CONFIG, cancel=cancel)
    assert result["cancelled"] is True
    assert catalog.stats()["files"] == 3


def test_scan_ignores_archives_and_junk(tmp_path: Path) -> None:
    share = tmp_path / "share"
    share.mkdir()
    (share / "Rapport.pdf").write_bytes(b"%PDF-1.4\n")
    (share / "Sauvegarde.zip").write_bytes(b"PK\x03\x04")
    (share / "Installateur.exe").write_bytes(b"MZ")
    (share / "~$Rapport.docx").write_bytes(b"lock")
    (share / "Thumbs.db").write_bytes(b"db")
    (share / "note.tmp").write_bytes(b"tmp")

    catalog = Catalog(tmp_path / "index.db")
    config = {
        "exclude_dirs": [],
        "threads": 2,
        "include_exts": [],
        "exclude_exts": [".zip", ".exe"],
        "exclude_names": ["thumbs.db", "~$*", "*.tmp"],
    }
    result = catalog.scan([str(share)], config)

    assert result["files"] == 1
    assert result["ignored"] == 5
    assert [f["name"] for f in catalog.search("")["files"]] == ["Rapport.pdf"]


def test_default_config_excludes_archives(tmp_path: Path) -> None:
    from docsearch.paths import DEFAULT_CONFIG

    share = tmp_path / "share"
    share.mkdir()
    (share / "doc.pdf").write_bytes(b"%PDF-1.4\n")
    (share / "doc.zip").write_bytes(b"PK\x03\x04")
    (share / "doc.7z").write_bytes(b"7z")
    catalog = Catalog(tmp_path / "index.db")
    result = catalog.scan([str(share)], DEFAULT_CONFIG)
    assert result["files"] == 1
    assert result["ignored"] == 2


def test_scan_reads_paths_beyond_260_characters(tmp_path: Path) -> None:
    """Windows masque les chemins > 260 caractères sans le préfixe étendu."""
    share = tmp_path / "share"
    deep = share
    for index in range(12):
        deep = deep / (f"dossier_{index:02d}_" + "x" * 25)
    deep.mkdir(parents=True)
    document = deep / "Rapport_tres_profond.txt"
    document.write_text("contenu profond", encoding="utf-8")
    assert len(str(document)) > 300

    catalog = Catalog(tmp_path / "index.db")
    result = catalog.scan([str(share)], CONFIG)

    assert result["files"] == 1
    found = catalog.search("profond")["files"]
    assert [f["name"] for f in found] == ["Rapport_tres_profond.txt"]
    assert found[0]["path"] == str(document)
    assert not found[0]["path"].startswith("\\\\?\\")


def test_scan_inaccessible_ne_vide_pas_l_index(tmp_path: Path) -> None:
    """Partage déconnecté : on garde l'index au lieu de le purger."""
    share = tmp_path / "share"
    make_share(share)
    catalog = Catalog(tmp_path / "index.db")
    premier = catalog.scan([str(share)], CONFIG)
    assert premier["files"] == 3

    share.rename(tmp_path / "share-hors-ligne")
    second = catalog.scan([str(share)], CONFIG)

    assert second["files"] == 3
    assert second["purged"] is False
    assert second["failed_roots"] == [str(share)]
    assert catalog.search("definitif")["files"], "les documents doivent rester cherchables"


def test_reglages_en_chaines_n_ignorent_plus_tout(tmp_path: Path) -> None:
    """Ancien config.json : "include_exts": ".pdf,.docx" (chaîne, pas liste)."""
    share = tmp_path / "share"
    make_share(share)
    catalog = Catalog(tmp_path / "index.db")
    result = catalog.scan([str(share)], {
        "threads": 4,
        "exclude_dirs": "__old",
        "include_exts": ".pdf,.docx",
        "exclude_exts": ".zip",
        "exclude_names": "thumbs.db,desktop.ini",
    })

    assert result["files"] == 2, result
    assert result["ignored"] >= 1


def test_total_et_offset_pour_afficher_les_suivants(tmp_path: Path) -> None:
    share = tmp_path / "share"
    (share / "Qualite" / "CRS").mkdir(parents=True)
    for i in range(25):
        (share / "Qualite" / "CRS" / f"Rapport_qualite_{i:02d}.pdf").write_bytes(b"%PDF")
    (share / "Qualite" / "Autre").mkdir()
    (share / "Qualite" / "Autre" / "Note.pdf").write_bytes(b"%PDF")

    catalog = Catalog(tmp_path / "index.db")
    catalog.scan([str(share)], CONFIG)

    first = catalog.search("rapport", limit=10)
    assert first["total"] == 25
    assert len(first["files"]) == 10

    second = catalog.search("rapport", limit=10, offset=10)
    assert second["total"] == 25
    assert len(second["files"]) == 10
    assert not ({f["path"] for f in first["files"]} & {f["path"] for f in second["files"]})

    last = catalog.search("rapport", limit=10, offset=20)
    assert len(last["files"]) == 5


def test_recherche_limitee_a_un_dossier(tmp_path: Path) -> None:
    share = tmp_path / "share"
    make_share(share)
    catalog = Catalog(tmp_path / "index.db")
    catalog.scan([str(share)], CONFIG)

    dossier = str(share / "Qualite" / "CRS")
    result = catalog.search("", folder=dossier)
    assert result["total"] == 1
    assert [f["name"] for f in result["files"]] == ["Rapport_définitif_abioCALIB.pdf"]
    assert result["folder"] == dossier

    parent = str(share / "Qualite")
    result = catalog.search("", folder=parent)
    assert result["total"] == 2


def test_fichier_supprime_quitte_l_index(tmp_path: Path) -> None:
    share = tmp_path / "share"
    make_share(share)
    catalog = Catalog(tmp_path / "index.db")
    catalog.scan([str(share)], CONFIG)

    (share / "Qualite" / "CRS" / "Rapport_définitif_abioCALIB.pdf").unlink()
    second = catalog.scan([str(share)], CONFIG)

    assert second["gone"] == 1
    assert second["files"] == 2
    assert catalog.search("definitif")["files"] == []


def test_dossier_supprime_retire_tout_son_contenu(tmp_path: Path) -> None:
    share = tmp_path / "share"
    make_share(share)
    catalog = Catalog(tmp_path / "index.db")
    catalog.scan([str(share)], CONFIG)
    assert catalog.search("validation")["files"], "le document doit être indexé"

    import shutil
    shutil.rmtree(share / "Qualite" / "PRS")
    second = catalog.scan([str(share)], CONFIG)

    assert second["files"] == 2
    assert catalog.search("validation")["files"] == []
    con = catalog.con()
    assert con.execute("SELECT count(*) FROM folders WHERE name='PRS'").fetchone()[0] == 0
    assert con.execute("SELECT count(*) FROM fts_dirs WHERE fts_dirs MATCH 'PRS'").fetchone()[0] == 0


def test_renommage_ne_laisse_pas_de_fantome(tmp_path: Path) -> None:
    share = tmp_path / "share"
    make_share(share)
    catalog = Catalog(tmp_path / "index.db")
    catalog.scan([str(share)], CONFIG)

    dossier = share / "Qualite" / "CRS"
    (dossier / "Rapport_définitif_abioCALIB.pdf").rename(dossier / "Rapport_final_abioCALIB.pdf")
    second = catalog.scan([str(share)], CONFIG)

    assert second["files"] == 3
    assert second["gone"] == 1
    assert catalog.search("definitif")["files"] == []
    assert [f["name"] for f in catalog.search("final")["files"]] == ["Rapport_final_abioCALIB.pdf"]


def test_sous_dossier_illisible_ne_supprime_rien(tmp_path: Path) -> None:
    """Un dossier refusé n'est pas réconcilié : ses documents restent indexés."""
    if not hasattr(__import__("os"), "geteuid") or __import__("os").geteuid() == 0:
        return
    share = tmp_path / "share"
    make_share(share)
    catalog = Catalog(tmp_path / "index.db")
    premier = catalog.scan([str(share)], CONFIG)
    assert premier["files"] == 3

    prs = share / "Qualite" / "PRS"
    prs.chmod(0o000)
    try:
        second = catalog.scan([str(share)], CONFIG)
    finally:
        prs.chmod(0o755)

    assert second["files"] == 3, "rien ne doit disparaître de l'index"
    assert catalog.search("validation")["files"], "le document reste cherchable"


def test_compactage_pas_a_chaque_analyse(tmp_path: Path) -> None:
    share = tmp_path / "share"
    make_share(share)
    catalog = Catalog(tmp_path / "index.db")
    catalog.scan([str(share)], CONFIG)
    premier = catalog.stats()["last_optimize"]
    assert premier

    catalog.scan([str(share)], CONFIG)
    assert catalog.stats()["last_optimize"] == premier


def test_revision_rapide_ne_relit_rien_si_personne_n_a_bouge(tmp_path: Path) -> None:
    share = tmp_path / "share"
    make_share(share)
    catalog = Catalog(tmp_path / "index.db")
    premier = catalog.scan([str(share)], CONFIG)
    assert premier["mode"] == "complete"

    second = catalog.scan([str(share)], CONFIG)
    assert second["mode"] == "rapide"
    assert second["listed"] == 0, "aucun dossier ne doit être relu"
    assert second["unchanged"] == 6, "1 racine + 5 dossiers sont seulement datés"
    assert second["visited"] == 0
    assert second["files"] == 3


def test_revision_rapide_voit_un_fichier_ajoute_au_fond(tmp_path: Path) -> None:
    share = tmp_path / "share"
    make_share(share)
    catalog = Catalog(tmp_path / "index.db")
    catalog.scan([str(share)], CONFIG)

    (share / "Qualite" / "CRS" / "Nouveau_abioSCOPE.docx").write_bytes(b"PK\x03\x04")
    second = catalog.scan([str(share)], CONFIG)

    assert second["mode"] == "rapide"
    assert second["listed"] == 1, "seul le dossier modifié est relu"
    assert second["added"] == 1
    assert [f["name"] for f in catalog.search("abioSCOPE")["files"]] == ["Nouveau_abioSCOPE.docx"]


def test_revision_rapide_voit_un_dossier_supprime_au_fond(tmp_path: Path) -> None:
    share = tmp_path / "share"
    make_share(share)
    catalog = Catalog(tmp_path / "index.db")
    catalog.scan([str(share)], CONFIG)

    import shutil
    shutil.rmtree(share / "Qualite" / "PRS")
    second = catalog.scan([str(share)], CONFIG)

    assert second["mode"] == "rapide"
    assert second["files"] == 2
    assert catalog.search("validation")["files"] == []


def test_revision_rapide_suit_un_renommage_de_dossier(tmp_path: Path) -> None:
    share = tmp_path / "share"
    make_share(share)
    catalog = Catalog(tmp_path / "index.db")
    catalog.scan([str(share)], CONFIG)

    (share / "Qualite" / "CRS").rename(share / "Qualite" / "CRS_2026")
    second = catalog.scan([str(share)], CONFIG)

    assert second["mode"] == "rapide"
    assert second["files"] == 3
    assert second["gone"] == 1
    resultat = catalog.search("definitif")["files"]
    assert len(resultat) == 1 and "CRS_2026" in resultat[0]["path"]


def test_analyse_complete_forcee_reverifie_tout(tmp_path: Path) -> None:
    share = tmp_path / "share"
    make_share(share)
    catalog = Catalog(tmp_path / "index.db")
    catalog.scan([str(share)], CONFIG)

    force = catalog.scan([str(share)], CONFIG, full=True)
    assert force["mode"] == "complete"
    assert force["listed"] == 6
    assert force["visited"] == 3


def test_racine_disparue_ne_vide_pas_l_index(tmp_path: Path) -> None:
    share = tmp_path / "share"
    make_share(share)
    catalog = Catalog(tmp_path / "index.db")
    catalog.scan([str(share)], CONFIG)

    import shutil
    shutil.move(str(share), str(tmp_path / "share-absent"))
    second = catalog.scan([str(share)], CONFIG)

    assert second["files"] == 3, "une racine absente n'est pas une suppression"
    assert second["failed_roots"] == [str(share)]
    assert second["purged"] is False


def test_base_en_schema_3_2_migre_et_repart_en_complet(tmp_path: Path) -> None:
    """Une base de la 3.4.0 (sans dates de dossier) doit migrer sans perte."""
    import sqlite3
    share = tmp_path / "share"
    share.mkdir()
    (share / "CR_abioCALIB.pdf").write_bytes(b"x")
    db = tmp_path / "index.db"
    con = sqlite3.connect(db)
    con.executescript("""
        CREATE TABLE docs (
            id INTEGER PRIMARY KEY, path TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
            body TEXT, ext TEXT, folder TEXT, size INTEGER, mtime REAL,
            status TEXT DEFAULT 'new', scan_id INTEGER);
        CREATE VIRTUAL TABLE fts USING fts5(name, folder, body, content='docs', content_rowid='id');
        CREATE TABLE folders (
            id INTEGER PRIMARY KEY, path TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
            depth INTEGER, parent TEXT, status TEXT DEFAULT 'new', scan_id INTEGER);
        CREATE VIRTUAL TABLE fts_dirs USING fts5(name, content='folders', content_rowid='id');
        CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT);
        INSERT INTO meta VALUES ('schema_version', '3.2');
    """)
    con.commit()
    con.close()

    catalog = Catalog(db)
    premier = catalog.scan([str(share)], CONFIG)
    assert premier["mode"] == "complete"
    assert premier["files"] == 1
    con = catalog.con()
    colonnes = {r[1] for r in con.execute("PRAGMA table_info(folders)")}
    assert {"mtime_ns", "verified"} <= colonnes
    assert con.execute("SELECT v FROM meta WHERE k='schema_version'").fetchone()[0] == "3.3"
    # et le passage suivant est bien rapide
    assert catalog.scan([str(share)], CONFIG)["mode"] == "rapide"


def test_dates_stockees_viennent_toutes_de_stat(tmp_path: Path) -> None:
    """La comparaison doit opposer deux valeurs de même origine.

    Sur SMB, la date rendue par l'énumération d'un dossier parent et celle
    rendue par un stat direct peuvent différer de quelques nanosecondes :
    mémoriser la première ferait relire le dossier à chaque passage.
    """
    import os
    share = tmp_path / "share"
    make_share(share)
    catalog = Catalog(tmp_path / "index.db")
    catalog.scan([str(share)], CONFIG)
    con = catalog.con()
    for table in ("folders", "roots"):
        for path, mtime_ns, verified in con.execute(
            f"SELECT path, mtime_ns, verified FROM {table} WHERE verified=1"
        ):
            assert mtime_ns == os.stat(path).st_mtime_ns, path


def test_parcours_dossier_montre_le_contenu_direct(tmp_path: Path) -> None:
    share = tmp_path / "share"
    make_share(share)
    (share / "Qualite" / "Note_interne.pdf").write_bytes(b"%PDF")
    catalog = Catalog(tmp_path / "index.db")
    catalog.scan([str(share)], CONFIG)

    qualite = str(share / "Qualite")
    result = catalog.search("", parent=qualite)
    assert sorted(f["name"] for f in result["folders"]) == ["CRS", "PRS"]
    assert [f["name"] for f in result["files"]] == ["Note_interne.pdf"]
    assert result["total"] == 1

    crs = catalog.search("", parent=str(share / "Qualite" / "CRS"))
    assert [f["name"] for f in crs["files"]] == ["Rapport_définitif_abioCALIB.pdf"]
    assert crs["folders"] == []


def test_recherche_dossier_ignore_les_dossiers_voisins(tmp_path: Path) -> None:
    share = tmp_path / "share"
    make_share(share)
    voisin = share / "Qualite2"
    voisin.mkdir()
    (voisin / "Rapport_voisin.pdf").write_bytes(b"%PDF")
    catalog = Catalog(tmp_path / "index.db")
    catalog.scan([str(share)], CONFIG)

    result = catalog.search("", folder=str(share / "Qualite"))
    noms = [f["name"] for f in result["files"]]
    assert "Rapport_voisin.pdf" not in noms
    assert result["total"] == 2


def test_recherche_dossier_par_mot_cle_reste_dans_le_dossier(tmp_path: Path) -> None:
    share = tmp_path / "share"
    make_share(share)
    (share / "Serveurs" / "Rapport_serveurs.pdf").write_bytes(b"%PDF")
    catalog = Catalog(tmp_path / "index.db")
    catalog.scan([str(share)], CONFIG)

    result = catalog.search("rapport", folder=str(share / "Qualite"))
    assert [f["name"] for f in result["files"]] == ["Rapport_définitif_abioCALIB.pdf"]
