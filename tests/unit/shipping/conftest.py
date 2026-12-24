"""One fake world per test, copied from a template built once per process."""

from pathlib import Path

import pytest

from tests.unit.shipping.fake_host import World, build_world, copy_world


@pytest.fixture(scope="session")
def world_template(tmp_path_factory: pytest.TempPathFactory) -> Path:
    root = tmp_path_factory.mktemp("world-template")
    build_world(root)
    return root


@pytest.fixture
def world(world_template: Path, tmp_path: Path) -> World:
    return copy_world(world_template, tmp_path)
