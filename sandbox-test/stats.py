def average(values):
    if not values:
        raise ValueError("average requires at least one value")
    return sum(values) / len(values)


def top(values, count):
    ordered = sorted(values, reverse=True)
    return ordered[:count]
