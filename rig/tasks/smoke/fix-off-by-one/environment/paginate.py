def page_count(total_items: int, page_size: int) -> int:
    """Return how many pages are needed to show total_items."""
    if page_size <= 0:
        raise ValueError("page_size must be positive")
    return total_items // page_size + 1
