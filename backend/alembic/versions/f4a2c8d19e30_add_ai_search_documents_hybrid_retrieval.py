"""add_ai_search_documents_hybrid_retrieval

Revision ID: f4a2c8d19e30
Revises: e8c1f4a7b2d9
Create Date: 2026-12-08 11:20:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


# revision identifiers, used by Alembic.
revision: str = 'f4a2c8d19e30'
down_revision: Union[str, None] = 'e8c1f4a7b2d9'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute("CREATE EXTENSION IF NOT EXISTS pg_trgm")
    op.create_table(
        'ai_search_documents',
        sa.Column('id', sa.Integer(), nullable=False),
        sa.Column('entity_type', sa.String(length=40), nullable=False),
        sa.Column('entity_id', sa.Integer(), nullable=False),
        sa.Column('owner_id', sa.Uuid(), nullable=True),
        sa.Column('tenant_id', sa.Uuid(), nullable=True),
        sa.Column('title', sa.String(length=255), nullable=False),
        sa.Column('content', sa.Text(), nullable=False),
        sa.Column('metadata_json', sa.JSON(), nullable=False),
        sa.Column('tsv', postgresql.TSVECTOR(), nullable=True),
        sa.Column('embedding', sa.LargeBinary(), nullable=True),
        sa.Column('content_hash', sa.String(length=64), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('entity_type', 'entity_id', name='uq_ai_search_docs_entity'),
    )
    op.create_index('ix_ai_search_docs_entity_type', 'ai_search_documents', ['entity_type'])
    op.create_index('ix_ai_search_docs_owner_id', 'ai_search_documents', ['owner_id'])
    op.create_index('ix_ai_search_docs_tenant_id', 'ai_search_documents', ['tenant_id'])
    op.create_index('ix_ai_search_docs_tsv', 'ai_search_documents', ['tsv'], postgresql_using='gin')
    op.execute(
        "CREATE INDEX ix_ai_search_docs_title_trgm ON ai_search_documents USING gin (title gin_trgm_ops)"
    )


def downgrade() -> None:
    op.execute("DROP INDEX IF EXISTS ix_ai_search_docs_title_trgm")
    op.drop_index('ix_ai_search_docs_tsv', table_name='ai_search_documents')
    op.drop_index('ix_ai_search_docs_tenant_id', table_name='ai_search_documents')
    op.drop_index('ix_ai_search_docs_owner_id', table_name='ai_search_documents')
    op.drop_index('ix_ai_search_docs_entity_type', table_name='ai_search_documents')
    op.drop_table('ai_search_documents')
