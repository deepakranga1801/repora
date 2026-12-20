from app.services.ledger import post_transaction


def test_post_transaction_exists():
    assert callable(post_transaction)
