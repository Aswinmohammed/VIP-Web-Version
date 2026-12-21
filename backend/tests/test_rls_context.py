from types import SimpleNamespace

from backend.app.services.rls import _restore_rls_context, set_rls_context


class Recorder:
    def __init__(self):
        self.info = {}
        self.calls = []
        self.dialect = SimpleNamespace(name="postgresql")

    def execute(self, statement, parameters):
        self.calls.append((str(statement), parameters))


def test_rls_context_is_restored_for_later_transactions():
    session = Recorder()
    set_rls_context(session, "tenant-a", "branch_admin", "branch-a", True)
    connection = Recorder()
    _restore_rls_context(session, SimpleNamespace(nested=False), connection)
    assert connection.calls == session.calls
    assert connection.calls[0][1]["tenant_id"] == "tenant-a"
    assert connection.calls[0][1]["is_production_hub"] == "true"


def test_rls_context_is_not_applied_without_context_or_on_savepoints():
    session, connection = Recorder(), Recorder()
    _restore_rls_context(session, SimpleNamespace(nested=False), connection)
    session.info["rls_context"] = {"tenant_id": "tenant-a"}
    _restore_rls_context(session, SimpleNamespace(nested=True), connection)
    assert connection.calls == []
