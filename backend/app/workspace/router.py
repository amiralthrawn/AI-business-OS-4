"""V4 "Données" workspace API: spreadsheet views, live accounting, export, history."""

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.access.deps import CurrentUser, get_current_user, require
from app.access.policy import VIEW_CATALOG, VIEW_FINANCE, VIEW_PROCUREMENT, VIEW_SALES
from app.core.entities import Company
from app.core.tenancy import current_company
from app.database import get_db
from app.workspace import service

router = APIRouter(prefix="/workspace", tags=["workspace"])

SHEET_PERMISSIONS = {"sales": VIEW_SALES, "purchases": VIEW_PROCUREMENT, "customers": VIEW_SALES, "suppliers": VIEW_PROCUREMENT, "listing": VIEW_CATALOG}


@router.get("/overview")
def overview(db: Session = Depends(get_db), company: Company = Depends(current_company), _: CurrentUser = Depends(get_current_user)) -> dict:
    return service.overview(db, company.id)


@router.get("/sheets/{sheet}")
def sheet(sheet: str, kind: str | None = None, db: Session = Depends(get_db), company: Company = Depends(current_company), user: CurrentUser = Depends(get_current_user)) -> list[dict]:
    if sheet not in SHEET_PERMISSIONS:
        raise HTTPException(status_code=404, detail="Vue inconnue")
    if not user.can(SHEET_PERMISSIONS[sheet]):
        raise HTTPException(status_code=403, detail="Votre profil n'a pas accès à cette vue.")
    if sheet in {"sales", "purchases"}:
        return service.documents_sheet(db, company.id, sheet, kind)
    if sheet == "customers":
        return service.customers_sheet(db, company.id)
    if sheet == "suppliers":
        return service.suppliers_sheet(db, company.id)
    return service.listing_sheet(db, company.id)


@router.get("/accounting")
def accounting(db: Session = Depends(get_db), company: Company = Depends(current_company), _: CurrentUser = Depends(require(VIEW_FINANCE))) -> dict:
    return service.accounting(db, company.id)


@router.get("/accounting/fec")
def fec(db: Session = Depends(get_db), company: Company = Depends(current_company), _: CurrentUser = Depends(require(VIEW_FINANCE))) -> Response:
    return Response(content=service.fec_csv(db, company), media_type="text/plain; charset=utf-8", headers={"Content-Disposition": 'attachment; filename="FEC.txt"'})


@router.get("/export")
def export(db: Session = Depends(get_db), company: Company = Depends(current_company), _: CurrentUser = Depends(require(VIEW_FINANCE))) -> Response:
    return Response(content=service.export_zip(db, company), media_type="application/zip", headers={"Content-Disposition": 'attachment; filename="export-donnees.zip"'})


class AskIn(BaseModel):
    question: str = Field(min_length=2, max_length=1000)


@router.post("/history/ask")
def ask(payload: AskIn, db: Session = Depends(get_db), company: Company = Depends(current_company), _: CurrentUser = Depends(get_current_user)) -> dict:
    return service.ask_history(db, company.id, payload.question)
