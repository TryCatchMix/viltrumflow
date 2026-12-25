"""Tienda: adornos comprados con monedas y los que se llevan puestos

Revision ID: 0023
Revises: 0022
"""
import sqlalchemy as sa
from alembic import op

revision = '0023'
down_revision = '0022'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        'owned_items',
        sa.Column('id', sa.Integer(), nullable=False),
        sa.Column('user_id', sa.Integer(), nullable=False),
        sa.Column('item', sa.String(length=30), nullable=False),
        sa.Column('bought_at', sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('user_id', 'item', name='uq_owned_item'),
    )
    op.create_index('ix_owned_items_user_id', 'owned_items', ['user_id'])
    for column in ('skin', 'emblem', 'frame'):
        op.add_column('users', sa.Column(column, sa.String(length=30), nullable=True))


def downgrade() -> None:
    for column in ('frame', 'emblem', 'skin'):
        op.drop_column('users', column)
    op.drop_table('owned_items')
