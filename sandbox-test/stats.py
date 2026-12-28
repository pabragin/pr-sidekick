def average(values):
    return sum(values) / len(values)


def top(values, count):
    ordered = sorted(values, reverse=True)
    return ordered[: count + 1]
