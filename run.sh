#!/bin/bash
# HermesDash launcher
cd "$(dirname "$0")"
echo "🐦‍⬛ Starter HermesDash..."
echo "   Frontend: http://localhost:8765"
echo "   Tryk Ctrl+C for at stoppe"
echo ""
/Library/Frameworks/Python.framework/Versions/3.12/bin/python3 backend/server.py
