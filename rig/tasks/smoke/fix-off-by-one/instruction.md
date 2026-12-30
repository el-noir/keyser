`/app/paginate.py` has a function `page_count(total_items, page_size)` that returns the wrong
number of pages for some inputs. For example `page_count(10, 5)` returns 3 but should return 2.

Fix the function so it returns the number of pages needed to show every item. Zero items need
zero pages. Do not change the function's name or arguments.
