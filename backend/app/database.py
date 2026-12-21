from collections.abc import Generator

from sqlalchemy import create_engine
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session, sessionmaker

from backend.app.core.config import get_settings


settings = get_settings()

database_url = make_url(settings.database_url)
engine_options = {
    "echo": settings.sql_echo,
    "future": True,
    "pool_pre_ping": True,
}
if database_url.drivername.startswith("postgresql"):
    engine_options.update(
        {
            "pool_size": settings.db_pool_size,
            "max_overflow": settings.db_max_overflow,
            "pool_recycle": 1800,
            "pool_timeout": settings.db_pool_timeout,
        }
    )

engine = create_engine(settings.database_url, **engine_options)
if settings.performance_diagnostics:
    from backend.app.services.performance import install_query_timing
    install_query_timing(engine)
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False, class_=Session)


def get_db() -> Generator[Session, None, None]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
