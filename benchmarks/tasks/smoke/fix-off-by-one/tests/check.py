import sys

sys.path.insert(0, "/app")
from paginate import page_count

cases = {(10, 5): 2, (11, 5): 3, (0, 5): 0, (1, 5): 1, (5, 5): 1, (4, 2): 2, (7, 1): 7}
bad = {args: (page_count(*args), want) for args, want in cases.items() if page_count(*args) != want}
if bad:
    print("wrong results:", bad)
    sys.exit(1)
try:
    page_count(3, 0)
except ValueError:
    pass
else:
    print("page_size=0 must still raise ValueError")
    sys.exit(1)
print("ok")
