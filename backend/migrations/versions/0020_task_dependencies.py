"""task dependencies and start dates, for the project timeline

Revision ID: 0020
Revises: 0019
"""
import sqlalchemy as sa
from alembic import op

revision = '0020'
down_revision = '0019'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column('tasks', sa.Column('start_date', sa.Date(), nullable=True))
    op.create_table(
        'task_dependencies',
        sa.Column('task_id', sa.Integer(), nullable=False),
        sa.Column('blocker_id', sa.Integer(), nullable=False),
        sa.ForeignKeyConstraint(['task_id'], ['tasks.id'], ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['blocker_id'], ['tasks.id'], ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('task_id', 'blocker_id'),
    )
    op.create_index('ix_task_dependencies_blocker_id', 'task_dependencies', ['blocker_id'])


def downgrade() -> None:
    op.drop_table('task_dependencies')
    op.execute('ALTER TABLE tasks DROP COLUMN start_date')
