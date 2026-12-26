"""actions on notifications: snooze and single-use tokens

Revision ID: 0017
Revises: 0016
"""
import sqlalchemy as sa
from alembic import op

revision = '0017'
down_revision = '0016'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column('tasks', sa.Column('snoozed_until', sa.DateTime(timezone=True), nullable=True))
    op.add_column('habits', sa.Column('snoozed_until', sa.DateTime(timezone=True), nullable=True))
    op.create_table(
        'used_tokens',
        sa.Column('jti', sa.String(64), primary_key=True),
        sa.Column('expires_at', sa.DateTime(timezone=True), nullable=False),
    )


def downgrade() -> None:
    op.drop_table('used_tokens')
    op.execute('ALTER TABLE habits DROP COLUMN snoozed_until')
    op.execute('ALTER TABLE tasks DROP COLUMN snoozed_until')
