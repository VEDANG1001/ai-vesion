"""Aggregated API v1 router."""

from fastapi import APIRouter

from app.api import audio, chat, conversations, emotion, feedback, health, memory, usage

api_v1_router = APIRouter()
api_v1_router.include_router(health.router)
api_v1_router.include_router(conversations.router)
api_v1_router.include_router(emotion.router)
api_v1_router.include_router(chat.router)
api_v1_router.include_router(audio.router)
api_v1_router.include_router(memory.router)
api_v1_router.include_router(feedback.router)
api_v1_router.include_router(usage.router)
