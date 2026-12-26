"""dated time entries: task timer and time added by hand

Revision ID: 0021
Revises: 0020
"""
import sqlalchemy as sa
from alembic import op

revision = '0021'
down_revision = '0020'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        'time_entries',
        sa.Column('id', sa.Integer(), nullable=False),
        sa.Column('user_id', sa.Integer(), nullable=False),
        sa.Column('task_id', sa.Integer(), nullable=True),
        sa.Column('project_id', sa.Integer(), nullable=True),
        sa.Column('title', sa.String(length=200), nullable=False),
        sa.Column('tags', sa.String(length=500), nullable=False),
        sa.Column('day', sa.Date(), nullable=False),
        sa.Column('seconds', sa.Integer(), nullable=False),
        sa.Column('source', sa.String(length=10), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['task_id'], ['tasks.id'], ondelete='SET NULL'),
        sa.ForeignKeyConstraint(['project_id'], ['projects.id'], ondelete='SET NULL'),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index('ix_time_entries_user_day', 'time_entries', ['user_id', 'day'])
    op.create_index('ix_time_entries_task_id', 'time_entries', ['task_id'])
    # En un proyecto compartido, el tiempo es de quien puso en marcha el cronómetro, aunque lo pare otra persona
    op.execute('ALTER TABLE tasks ADD COLUMN timer_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL')


def downgrade() -> None:
    op.drop_column('tasks', 'timer_user_id')
    op.drop_table('time_entries')
